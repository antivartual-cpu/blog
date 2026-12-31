import { HttpError } from './errors.js';
import { toBase64 } from './crypto.js';

const API = 'https://api.github.com';

export function createGitHub({ fetch: fetchImpl, token, owner, repo, branch }) {
  async function request(path, init = {}) {
    let response;
    try {
      response = await fetchImpl(API + path, {
        ...init,
        headers: {
          Accept: 'application/vnd.github+json',
          Authorization: `Bearer ${token}`,
          'User-Agent': 'AntiVirtual-CMS',
          'X-GitHub-Api-Version': '2022-11-28',
          ...(init.body ? { 'Content-Type': 'application/json' } : {}),
        },
      });
    } catch {
      throw new HttpError(502, 'GitHubに接続できませんでした。時間をおいて再試行してください。', 'github_unreachable');
    }
    if (response.status === 401) throw new HttpError(401, 'GitHubの認証が失効しました。再ログインしてください。', 'session_expired');
    return response;
  }

  async function graphql(query, variables) {
    const response = await request('/graphql', { method: 'POST', body: JSON.stringify({ query, variables }) });
    const body = await response.json().catch(() => null);
    if (!response.ok || !body) throw new HttpError(502, `GitHub APIエラー (${response.status})`, 'github_error');
    return body;
  }

  async function headOid() {
    const body = await graphql(
      'query($owner:String!,$repo:String!,$ref:String!){repository(owner:$owner,name:$repo){ref(qualifiedName:$ref){target{oid}}}}',
      { owner, repo, ref: `refs/heads/${branch}` },
    );
    const oid = body.data?.repository?.ref?.target?.oid;
    if (!oid) throw new HttpError(502, 'ブランチを読み取れません。GitHub Appのインストール先を確認してください。', 'github_error');
    return oid;
  }

  const BLOB = '... on Blob { oid text isTruncated }';
  const TREE = `... on Tree { entries { name type object { ${BLOB} } } }`;

  /** Read several paths as of one commit, in a single request. */
  async function read(oid, paths) {
    if (!paths.length) return {};
    const variables = { owner, repo };
    const declarations = [];
    const fields = paths.map(({ path, tree }, i) => {
      variables[`e${i}`] = `${oid}:${path}`;
      declarations.push(`$e${i}:String!`);
      return `f${i}: object(expression:$e${i}) { ${tree ? TREE : BLOB} }`;
    });
    const body = await graphql(
      `query($owner:String!,$repo:String!,${declarations.join(',')}){repository(owner:$owner,name:$repo){${fields.join(' ')}}}`,
      variables,
    );
    if (body.errors || !body.data?.repository) throw new HttpError(502, 'リポジトリの読み取りに失敗しました。', 'github_error');
    const result = {};
    paths.forEach(({ path }, i) => { result[path] = body.data.repository[`f${i}`]; });
    return result;
  }

  /** One atomic commit that only succeeds if the branch is still at `expectedHeadOid`. */
  async function commit(expectedHeadOid, message, additions, deletions) {
    const body = await graphql(
      'mutation($input:CreateCommitOnBranchInput!){createCommitOnBranch(input:$input){commit{oid url}}}',
      {
        input: {
          branch: { repositoryNameWithOwner: `${owner}/${repo}`, branchName: branch },
          expectedHeadOid,
          message: { headline: message.slice(0, 120) },
          fileChanges: {
            additions: additions.map(f => ({
              path: f.path,
              contents: toBase64(f.bytes || new TextEncoder().encode(f.text)),
            })),
            deletions: deletions.map(path => ({ path })),
          },
        },
      },
    );
    const result = body.data?.createCommitOnBranch?.commit;
    if (result) return result;
    const error = body.errors?.[0];
    if (error?.type === 'STALE_DATA' || /expected .*head|to point to/i.test(error?.message || '')) return null;
    if (error?.type === 'FORBIDDEN') throw new HttpError(403, 'このリポジトリへの書き込み権限がありません。', 'forbidden');
    throw new HttpError(502, `保存に失敗しました: ${error?.message || 'GitHub APIエラー'}`, 'github_error');
  }

  async function user() {
    const response = await request('/user');
    if (!response.ok) throw new HttpError(502, 'GitHubユーザーを確認できません。', 'github_error');
    return response.json();
  }

  async function latestRun() {
    const response = await request(`/repos/${owner}/${repo}/actions/workflows/publish-scheduled.yml/runs?branch=${branch}&per_page=1`);
    if (!response.ok) return null;
    const run = (await response.json()).workflow_runs?.[0];
    return run ? { status: run.status, conclusion: run.conclusion, url: run.html_url, createdAt: run.created_at, sha: run.head_sha } : null;
  }

  return { headOid, read, commit, user, latestRun };
}

export const treeEntries = tree => (tree?.entries || []).filter(e => e.type === 'blob');

export function blobText(blob, path) {
  if (!blob) return null;
  if (blob.isTruncated || typeof blob.text !== 'string') throw new HttpError(422, `${path} は大きすぎるか、テキストではありません。`);
  return blob.text;
}
