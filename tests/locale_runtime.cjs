const fs = require('node:fs');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const base=process.argv[2];
const html=fs.readFileSync(base+'/posts/cassetteman-story/index.html','utf8');
const attr=k=>html.match(new RegExp(k+'="([^"]*)"'))[1].replaceAll('&quot;','"');
const detection=html.match(/<script>\s*([\s\S]*?)<\/script>/)[1];
const script=fs.readFileSync(base+'/assets/js/locale.js','utf8');
const langs=attr('data-available-languages').split(',');
async function verify(preferences,expected,failure='') {
  const root={lang:'en',dir:'ltr',dataset:{availableLanguages:langs.join(','),siteBase:attr('data-site-base')},classList:{add(){},remove(){}}};
  const article={lang:'en',dir:'ltr',dataset:{articleId:attr('data-article-id'),sourceSha256:attr('data-source-sha256'),translationMap:attr('data-translation-map')}};
  const title={textContent:'English title'},body={innerHTML:'English text'};
  article.querySelector=k=>({'[data-article-title]':title,'[data-article-body]':body})[k];
  const requests=[];
  let done;
  const finished=new Promise(resolve=>done=resolve);
  const ctx={document:{documentElement:root,querySelector:k=>k==='article[data-article-id]'?article:null,querySelectorAll:()=>[],dispatchEvent:done},navigator:{languages:preferences,language:preferences[0]},URL,AbortController,setTimeout,clearTimeout,location:{href:'http://localhost/blog/posts/cassetteman-story/'},Event,console:{warn(){}},fetch:async url=>{
    requests.push(url.pathname);
    if (failure==='catalog' && url.pathname.endsWith('catalog.json')) return {ok:false,status:404};
    const data=JSON.parse(fs.readFileSync(base+url.pathname.slice(5),'utf8'));
    if (failure==='hash' && data.articleId) data.sourceSha256='invalid';
    return {ok:true,json:async()=>data};
  }};
  vm.runInNewContext(detection,ctx);
  vm.runInNewContext(script,ctx);
  await finished;
  assert.equal(root.lang,failure==='catalog'?'en':expected);
  assert.equal(article.dir,expected==='ar'&&!failure?'rtl':'ltr');
  assert.deepEqual(requests,expected==='en'?[]:
    [`/blog/assets/i18n/${expected}/catalog.json`,`/blog/assets/i18n/${expected}/posts/cassetteman-story.json`]);
  if(expected==='en'||failure) assert.equal(body.innerHTML,'English text');
  else assert.equal(body.innerHTML,JSON.parse(fs.readFileSync(base+requests[1].slice(5),'utf8')).bodyHtml);
}
function verifyRevealDeadline() {
  const classes = new Set();
  const callbacks = [];
  const root = {
    dataset: { availableLanguages: langs.join(',') },
    classList: { add: name => classes.add(name), remove: name => classes.delete(name) }
  };
  vm.runInNewContext(detection, {
    document: { documentElement: root },
    navigator: { languages: ['ja-JP'] },
    setTimeout: (callback, delay) => callbacks.push({ callback, delay })
  });
  assert.ok(classes.has('locale-pending'));
  assert.equal(callbacks.length, 1);
  assert.equal(callbacks[0].delay, 300);
  callbacks[0].callback();
  assert.ok(!classes.has('locale-pending'), 'English must be visible if the deferred script never loads');
}
function verifyLegacy() {
  let redirected;
  const document = {
    documentElement: { dataset: { locale: 'ja', siteBase: '/blog/' } },
    querySelector: selector => selector === '[data-legacy-target]'
      ? { dataset: { legacyTarget: '/blog/posts/cassetteman-story/' } }
      : null
  };
  vm.runInNewContext(script, {
    document, URL,
    location: {
      href: 'https://example.test/blog/articles/old/?src=legacy#comments',
      search: '?src=legacy', hash: '#comments',
      replace: target => { redirected = target; }
    },
    fetch: () => assert.fail('Legacy redirect must not fetch translations')
  });
  assert.equal(redirected, 'https://example.test/blog/posts/cassetteman-story/?src=legacy#comments');
}
(async()=>{
  verifyLegacy();
  verifyRevealDeadline();
  assert.equal(langs.length,20);
  for(const lang of langs) await verify([lang],lang);
  for(const [tag,locale] of [['pt-BR','pt'],['zh-MO','zh-Hant'],['zh-Hans-HK','zh-Hans'],['zh','zh-Hans'],['ja-JP','ja'],['zz-ZZ','en']]) await verify([tag],locale);
  await verify(['zz-ZZ','th-TH'],'th');
  await verify(['ar-EG'],'ar','catalog');
  await verify(['ar-EG'],'ar','hash');
  console.log('20 locale paths + 9 regional/fallback scenarios + legacy redirect + reveal deadline passed');
})().catch(e=>{console.error(e);process.exitCode=1;});
