// Run from the repository root. Use --report to inventory potential hardcoded labels.
const fs = require('node:fs')
const path = require('node:path')
const ts = require('typescript')
const assert = require('node:assert/strict')
const root = 'packages/frontend/src'
const source = fs.readFileSync(root + '/i18n/translations.ts','utf8')
const data = {}
const js = ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText
require('node:vm').runInNewContext(js,{exports:data})
const {translations, languages} = data
function compare(expected, value, key) {
  if (expected && typeof expected === 'object') {
    assert.deepEqual(Object.keys(value).sort(),Object.keys(expected).sort(),key)
    for (const child of Object.keys(expected)) compare(expected[child],value[child],key+'.'+child)
  } else {
    assert.equal(typeof value,typeof expected,key)
    if(key.startsWith('en.') && typeof value==='string' && !key.includes('.languages.'))assert.doesNotMatch(value,/[а-яёіў]/i,key)
    if(typeof expected==='string' && expected.trim())assert.ok(value.trim(),key)
  }
}
for(const lang of languages) compare(translations.en,translations[lang],lang)
console.log('Dictionary structure OK:',languages.join(', '))
const report = process.argv.includes('--report')
const files = fs.readdirSync(root,{recursive:true}).filter(f=>f.endsWith('.tsx'))
let found=0
for(const file of files){
  const src=ts.createSourceFile(file,fs.readFileSync(path.join(root,file),'utf8'),ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX)
  const labels=[]
  function localizedBranch(n){
    for(let cur=n.parent;cur;cur=cur.parent){
      if(ts.isPropertyAssignment(cur)&&['ru','be'].includes(cur.name.getText(src))){
        const names=cur.parent.properties.map(p=>p.name?.getText(src))
        if(languages.every(lang=>names.includes(lang)))return true
      }
    }
    return false
  }
  function visit(n){
    if(ts.isJsxText(n)||ts.isStringLiteral(n)&&ts.isJsxAttribute(n.parent)){
      if(/[а-яёіў]/i.test(n.text)&&!localizedBranch(n))labels.push((src.getLineAndCharacterOfPosition(n.getStart()).line+1)+' '+n.text.trim().slice(0,45))
    }
    ts.forEachChild(n,visit)
  }
  visit(src)
  if(labels.length) console.log(file,labels.length,labels.slice(0,2).join(', '))
  found+=labels.length
}
console.log('Cyrillic JSX literals:',found)
if(!report)assert.equal(found,0)
