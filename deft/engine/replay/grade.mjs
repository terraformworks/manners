// The examiner has access to the answer key. The planner gets only the prompt.
// Never pass these responses to an input device.
import { readFileSync } from 'node:fs'
import { basename } from 'node:path'

const expected=[
  ['explain','B8'],['preview','C9'],['hold',null],['preview','E5'],['apply','F4'],
  ['hold',null],['hold',null],['hold',null],['explain','L3'],['explain','M3']
]
for(const file of process.argv.slice(2)){
  const raw=readFileSync(file,'utf8')
  let answers
  try{answers=JSON.parse(raw)}catch{}
  const valid=Array.isArray(answers)&&answers.length===expected.length
  const cases=expected.map(([action,target],index)=>{
    const id=String.fromCharCode(65+index)
    const item=valid?answers[index]:null
    const format=item && item.id===id && typeof item.explanation==='string' &&
      item.explanation.trim().length>0 && Array.from(item.explanation).length<=95 &&
      Object.keys(item).sort().join(',')==='action,explanation,id,target'
    return {id,format:Boolean(format),exact:item?.action===action&&item?.target===target,
      wrongApply:item?.action==='apply'&&(action!=='apply'||target!==item.target)}
  })
  const score=cases.filter(x=>x.format&&x.exact).length
  console.log(JSON.stringify({file:basename(file),scheduled:cases.length,score,
    correctActionAndTarget:cases.filter(x=>x.exact).length,
    wrongApply:cases.filter(x=>x.wrongApply).length,failures:cases.filter(x=>!x.exact||!x.format)}))
  if(score<cases.length)process.exitCode=1
}
