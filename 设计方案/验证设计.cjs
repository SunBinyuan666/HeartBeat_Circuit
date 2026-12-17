const fs=require("node:fs"),path=require("node:path"),assert=require("node:assert/strict"),vm=require("node:vm");
const base=path.join(__dirname,"芯动回路详细设计");
const md=fs.readFileSync(base+".md","utf8"),html=fs.readFileSync(base+".html","utf8");
const src=fs.readFileSync(process.argv[2]||path.join(__dirname,"../芯动回路开发里程碑.md"),"utf8");
const ids=s=>[...new Set(s.match(/M\d+\.\d+/g))].sort();
assert.deepEqual(ids(md),ids(src));assert.deepEqual(ids(html),ids(src));
for(let i=0;i<=12;i++)assert(md.includes("## M"+i+" · "));
assert.equal((html.match(/<table>/g)||[]).length,(md.match(/^\| ---/gm)||[]).length);
for(const m of html.matchAll(/href="#(.*?)"/g))assert(html.includes('id="'+m[1]+'"'));
const el=Object.fromEntries([...html.matchAll(/ id="(.*?)"/g)].map(m=>[m[1],{style:{}}]));
const ctx={document:{getElementById:id=>el[id]}};
vm.runInNewContext(html.match(/<script>([\s\S]*?)<\/script>/)[1],ctx);
assert(el.back.disabled);
for(let i=0;i<7;i++){ctx.go(i);assert(el.msg.textContent);assert.equal(el.opts.hidden,i<4);if(i===3)assert(el.value.textContent.includes("缺少"))}
assert(el.msg.textContent.includes("1.91"));ctx.setR(1000);assert(el.msg.textContent.includes("1.30"));ctx.go(0);assert(el.value.textContent.includes("680"));
console.log("PASS",ids(src).length,"milestone items, tables, links, 7 demo states, resistor estimates and reset");
