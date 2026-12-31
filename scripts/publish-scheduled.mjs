import fs from "node:fs";
import path from "node:path";
const dir="_scheduled",out="_posts",now=Date.now();
if(!fs.existsSync(dir))process.exit(0);
const files=fs.readdirSync(dir).filter(x=>x.endsWith(".md"));
let moved=0;
for(const name of files){
 const source=path.join(dir,name),text=fs.readFileSync(source,"utf8");
 const match=text.match(/^date:\s*['"]?(\d{4}-\d\d-\d\d)(?:[ T](\d\d:\d\d:\d\d))?/m);
 if(!match)continue;
 const when=Date.parse((match[1]+"T"+(match[2]||"00:00:00")+"+09:00"));
 if(!Number.isFinite(when)||when>now)continue;
 const slug=name.replace(/\.md$/,"");
 const target=path.join(out,match[1]+"-"+slug+".md");
 if(fs.existsSync(target))continue;
 fs.renameSync(source,target);moved++;
}
if(moved)console.log("Published "+moved+" scheduled article(s).");else console.log("No scheduled articles due.");
