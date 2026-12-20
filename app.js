const $ = id => document.getElementById(id)
const tabs = [...document.querySelectorAll('nav button')]
const scope = $('scope'), filter = $('filter'), tree = $('tree')
const esc = s => String(s ?? '').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;')
const labels = {idle:'未実行',running:'実行中',starting:'開始中',preparing:'準備中',queued:'順番待ち',waiting:'確認待ち',failed:'エラー',completed:'完了',interrupted:'中断',cancelled:'キャンセル',rolled_back:'取り消し'}
const providers = {codex:'Codex',claudeAgent:'Claude',antigravity:'Antigravity'}
let view = 0, nodes = [], projects = {}, byId = new Map(), folded = new Set(), busy = false, last = ''
const waiting = n => n.alerts.length || n.status === 'waiting'
const state = n => waiting(n) ? 'wait' : n.status === 'failed' ? 'error' : n.status === 'running' ? 'active' : ''
const count = (list,key) => list.filter(n=>state(n)===key).length
const dateLabel = seconds => new Date(seconds*1000).toLocaleString('ja-JP',{
  month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'
})
const selections = new Map()
let latestLimits, checking = false
const periodName = key => key==='5h' ? '5時間' : key==='weekly' ? '7日間' : key.slice(6)
const shortName = key => key==='5h' ? '5H' : key==='weekly' ? '7D' : periodName(key)
const usedPercent = q => +(100-q.left).toFixed(1)
const expired = q => q?.reset && q.reset*1000 <= Date.now()
const windowKeys = g=>['5h','weekly',...Object.keys(g).filter(k=>k.startsWith('model:'))]
function quotaRow(key, q){
  const name = esc(periodName(key))
  if(!q || expired(q)) return `<div class="quota">${name}<span>${q?'更新待ち':'情報なし'}</span></div>`
  const minutes = Math.ceil((q.reset*1000-Date.now())/60000)
  const until = minutes>=1440 ? (minutes/1440).toFixed(1)+'日' :
    (minutes>=60? Math.floor(minutes/60)+'時間':'')+minutes%60+'分'
  const reset = q.reset ? 'あと'+until : '日時未定'
  return `<div class="quota" title="${q.reset?dateLabel(q.reset)+' リセット':''}">
    ${name}<span>${reset}</span><b>残り ${q.left.toFixed(1)}%</b>
    <progress aria-label="${name}の使用率" max="100" value="${usedPercent(q)}"></progress></div>`
}

function graph(q, key, checked){
  if(!q || expired(q)) return '<p>現在の枠の情報がありません</p>'
  const points = q.points?.length ? q.points : [[checked,usedPercent(q)]]
  const duration = key==='5h' ? 18000 : 604800
  const end = q.reset || checked
  const start = end-duration
  const used = usedPercent(q)
  const elapsed = checked-start
  const forecast = q.reset && elapsed>=120 && elapsed<duration ? used*duration/elapsed : null
  const color = forecast>=90 ? 'danger' : ''
  const x = t => +(8+304*Math.max(0,Math.min(1,(t-start)/duration))).toFixed(2)
  const y = v => +(76-0.68*v).toFixed(2)
  const stroke = points.map(([t,v],i)=>`${!i || t-points[i-1][0]>360?'M':'L'}${x(t)},${y(v)}`).join('')
  const endX = forecast>100 ? x(start+duration*100/forecast) : x(end)
  const endY = y(Math.min(forecast,100))
  const prediction = forecast===null ? '予測なし' : forecast>100 ?
    dateLabel(start+duration*100/forecast)+' に上限予測' : 'リセット時予測 '+forecast.toFixed(1)+'%'
  const label = t=>new Date(t*1000).toLocaleString('ja-JP',key==='5h'?
    {hour:'2-digit',minute:'2-digit'}:{month:'numeric',day:'numeric'})
  return `<div class="chart ${color}">
    <div class="usageHead"><b>使用 ${used.toFixed(1)}%</b><b title="枠の開始から現在までの平均ペースで試算">${prediction}</b></div>
    <svg data-period="${esc(key)}" viewBox="0 0 320 100" role="img" aria-label="${esc(periodName(key))} 使用率 ${used}%、${prediction}">
      <path d="M8 8H312" stroke-dasharray="3 4" stroke="#eda2a2"/>
      <path d="M8 42H312 M8 76H312" stroke="#dfe6ec"/>
      <path d="${stroke}" fill="none" stroke="currentColor" stroke-width="2"/>
      ${forecast===null?'':`<path d="M${x(checked)} ${y(used)} L${endX} ${endY}" fill="none" stroke="currentColor" stroke-width="1.8" stroke-dasharray="4 3"/>
      <circle cx="${endX}" cy="${endY}" r="3.6" fill="white" stroke="currentColor" stroke-width="1.8"/>`}
      <circle cx="${x(checked)}" cy="${y(used)}" r="3.5" fill="currentColor"/>
      <circle class="cursorPoint" r="3.5" fill="currentColor" visibility="hidden"/>
      <text x="8" y="94">${label(start)}</text><text x="312" y="94" text-anchor="end">${label(end)}</text>
    </svg>
    <div class="usageHead"><span class="chartLabel">${q.reset?'リセット '+dateLabel(end):'リセット日時なし'}</span><span>${points.length} 件蓄積</span></div>
  </div>`
}
function renderLimits(){
  if(!latestLimits) return
  const cards = []
  for(const [id,name] of Object.entries(providers)){
    const item=latestLimits[id] || {}
    if(!item.groups?.length){
      cards.push(`<div class="usageCard"><b>${name}</b><p>${esc(item.error||'情報なし')}</p></div>`)
      continue
    }
    for(const [i,g] of item.groups.entries()){
      const uid=id+'-'+i
      const keys=windowKeys(g)
      const active=keys.filter(k=>g[k] && !expired(g[k]))
      const key=active.includes(selections.get(uid))?selections.get(uid):active.includes('weekly')?'weekly':active[0]
      const buttons=keys.map((k,n)=>`<button data-card="${uid}" data-index="${n}" aria-pressed="${k===key}" ${active.includes(k)?'':'disabled'}>${esc(shortName(k))}</button>`).join('')
      cards.push(`<div class="usageCard">
        <div class="usageHead"><b>${name}</b><span>${dateLabel(item.checked)} 取得</span></div>
        ${g.name?'<h4>'+esc(g.name)+'</h4>':''}
        ${item.error||item.warning?`<div class="error">${esc(item.error||item.warning)}</div>`:''}
        ${keys.map(k=>quotaRow(k,g[k])).join('')}
        <div class="plot"><div class="usageHead"><b>使用率の推移</b><div class="periods">${buttons}</div></div>
        ${graph(g[key],key,item.checked)}</div></div>`)
    }
  }
  $('usageCards').innerHTML=cards.join('')
}
$('usageCards').onclick=e=>{
  const btn=e.target.closest('button[data-card]')
  if(!btn) return
  const [id,i]=btn.dataset.card.split('-')
  const group=latestLimits[id].groups[i]
  selections.set(btn.dataset.card,windowKeys(group)[btn.dataset.index])
  renderLimits()
}
$('usageCards').addEventListener('pointermove',e=>{
  const svg=e.target.closest('svg[data-period]')
  if(!svg) return
  const card=svg.closest('.usageCard')
  const [id,i]=card.querySelector('[data-card]').dataset.card.split('-')
  const item=latestLimits[id]
  const key=svg.dataset.period
  const q=item.groups[i][key]
  if(!q.points?.length) return
  const duration=key==='5h'?18000:604800
  const start=(q.reset||item.checked)-duration
  const x=new DOMPoint(e.clientX,e.clientY).matrixTransform(svg.getScreenCTM().inverse()).x
  const target=start+(x-8)*duration/304
  const [t,v]=q.points.reduce((a,b)=>Math.abs(a[0]-target)<=Math.abs(b[0]-target)?a:b)
  const marker=svg.querySelector('.cursorPoint')
  const label=card.querySelector('.chartLabel')
  label.dataset.original ??= label.textContent
  const close=Math.abs(target-t)<duration/30
  label.textContent=close?dateLabel(t)+' · 使用 '+v+'%':label.dataset.original
  marker.setAttribute('visibility',close?'visible':'hidden')
  marker.setAttribute('cx',8+304*(t-start)/duration)
  marker.setAttribute('cy',76-0.68*v)
  svg.onpointerleave=()=>{
    label.textContent=label.dataset.original
    marker.setAttribute('visibility','hidden')
  }
})
async function refreshLimits(){
  if(checking || view!==0) return
  checking=true
  try{
    const res=await fetch('/limits',{headers:{'X-Viewer':'limits'}})
    if(!res.ok) throw Error()
    latestLimits=await res.json()
    renderLimits()
  }catch{
    $('usageCards').textContent='利用枠を取得できません。'
  }finally{checking=false}
}
function draw(){
  $('usagePanel').hidden=view!==0
  tabs.forEach((t,i)=>t.classList.toggle('selected',i===view))
  scope.hidden = view===0 || view===3
  filter.hidden = view===3
  const options = view===1 ? Object.entries(projects) : nodes.filter(n=>!n.parent).map(n=>[n.id,projects[n.pid]+' / '+n.title])
  const prev = scope.value
  scope.innerHTML = options.map(([id,title])=>`<option value="${esc(id)}">${esc(title)}</option>`).join('')
  if(options.some(([id])=>id===prev)) scope.value=prev
  const owned = nodes.filter(n=>view===1 ? n.pid===scope.value : view===2 ? n.top===scope.value : true)
  const stats = [['セッション',owned.length,''],['実行中',count(owned,'active'),'active'],['対応待ち',count(owned,'wait'),'wait'],['エラー',count(owned,'error'),'error']]
  $('stats').innerHTML = stats.map(([name,num,key])=>`<button class="${key}" data-state="${key}">${name}<strong>${num}</strong></button>`).join('')
  const query = $('search').value.toLowerCase().trim()
  const key = view===3 ? 'wait' : filter.value
  const match = n => (!key || state(n)===key) && (!$('hide').checked || n.status!=='completed' || waiting(n)) &&
    [n.title,projects[n.pid],n.provider,providers[n.provider],n.model,n.effort,...(n.issues || []).map(i=>i.scope+i.key)].join(' ').toLowerCase().includes(query)
  const matches = new Set(owned.filter(match).map(n=>n.id))
  const visible = new Set(matches)
  const filtering = key || query || $('hide').checked
  for(const n of nodes){
    if(view===1 && !filtering && visible.has(n.parent)) visible.add(n.id)
  }
  for(const n of [...nodes].reverse()){
    if(visible.has(n.id) && n.parent) visible.add(n.parent)
  }
  const groups = new Map()
  const shown = new Set()
  for(const n of nodes){
    if(!visible.has(n.id) || (n.parent && (!shown.has(n.parent)||folded.has(n.parent)))) continue
    shown.add(n.id)
    const pid = view===1 ? scope.value : byId.get(n.top).pid
    if(!groups.has(pid)) groups.set(pid,[])
    groups.get(pid).push(n)
  }
  if(!filtering && view===0) for(const pid of Object.keys(projects)) if(!groups.has(pid)) groups.set(pid,[])
  const row = n => {
    const u = n.usage
    const tokens = u?.measured ? u.tokens.toLocaleString('ja-JP')+' tok' : ''
    const usage = u ? [tokens, u.missing ? '未計測 '+u.missing+'件' : ''].filter(Boolean).join(' / ') : ''
    const branch = n.children.some(id=>visible.has(id))
    const cross = n.pid!==byId.get(n.top).pid || (view===1 && n.pid!==scope.value)
    const badge = (num,cls,label)=> num ? `<small class="${cls}">${label} ${num}</small>` : ''
    return `<div class="row ${matches.has(n.id)?'':'context'}">
      <div class="name">${'<em></em>'.repeat(Math.min(12,n.depth-1))}
      ${branch?`<button data-fold="${esc(n.id)}" aria-expanded="${!folded.has(n.id)}" aria-label="配下を切り替え">${folded.has(n.id)?'›':'⌄'}</button>`:'<span class="leaf">•</span>'}
      <a href="${esc(n.url)}" title="${esc(n.title)}">${esc(n.title)}</a>
      ${(n.issues || []).map(i=>`<small title="${esc(i.scope)}">${esc(i.key)}</small>`).join('')}
      ${usage?`<small title="このセッションで確定したターンの入力＋出力">${usage}</small>`:''}
      ${cross?`<small>${esc(projects[n.pid])}</small>`:''}
      ${n.detached?'<small>親を特定できません</small>':''}
      ${n.relation==='fork'?'<small>分岐</small>':''}
      ${badge(n.pending-Number(!!waiting(n)),'wait','配下待ち')}${badge(n.errors-Number(n.status==='failed'),'error','配下エラー')}</div>
      <span class="depth">第${n.depth}階層</span>
      <span class="model" title="${esc(n.model)}">${esc(providers[n.provider]||n.provider)}<span class="effort">effort: ${esc(n.effort || "未記録")}</span><sub>${esc(n.model)}</sub></span>
      <b class="${state(n)}">● ${esc(n.alerts.length?n.alerts.join('・')+'待ち':labels[n.status]||n.status)}</b></div>`
  }
  const summary = pid => {
    const members = nodes.filter(n=>n.pid===pid)
    return `所属 ${members.length}　実行中 ${count(members,"active")}　対応待ち ${count(members,"wait")}　エラー ${count(members,"error")}`
  }
  tree.innerHTML = [...groups].map(([pid,list])=>`<article><h2><button data-project="${esc(pid)}">▱　${esc(projects[pid])}</button><span>${summary(pid)}</span></h2>${list.map(row).join('')||'<p>このプロジェクトを起点とするセッションはありません</p>'}</article>`).join('') || '<p>該当するセッションはありません</p>'
  $('fold').textContent=folded.size?'すべて展開':'すべて折りたたむ'
}
function change(i){
  view=i
  if(i===0) refreshLimits()
  filter.value=''
  $('search').value=''
  folded.clear()
  draw()
}
tabs.forEach((t,i)=>t.onclick=()=>change(i))
for(const id of ['scope','filter','search','hide']) $(id).oninput=()=>{folded.clear();draw()}
$('stats').onclick=e=>{
  const button=e.target.closest('button')
  if(!button) return
  if(view===3) change(0)
  filter.value=button.dataset.state
  folded.clear()
  draw()
}
tree.onclick=e=>{
  const button=e.target.closest('button')
  if(!button) return
  const {project,fold}=button.dataset
  if(project){change(1);scope.value=project}
  if(fold) folded.has(fold)?folded.delete(fold):folded.add(fold)
  draw()
}
$('fold').onclick=()=>{
  folded=folded.size?new Set():new Set(nodes.filter(n=>n.children.length).map(n=>n.id))
  draw()
}
async function refresh(){
  if(busy) return
  busy=true
  try{
    const res=await fetch('/data')
    if(!res.ok) throw Error()
    const raw=await res.text()
    if(raw!==last){
      const data=JSON.parse(raw)
      nodes=data.nodes
      projects=data.projects
      byId=new Map(nodes.map(n=>[n.id,n]))
      draw()
      last=raw
    }
    $('notice').textContent=''
    $('sync').textContent='↻  '+new Date().toLocaleTimeString('ja-JP')+' 更新 · 5秒ごと'
  }catch{
    $('notice').textContent='データを取得できません。T3 Code とビューアーの起動状態をご確認ください。表示中の情報は最新ではありません。'
    $('sync').textContent='再試行'
  }finally{busy=false}
}
$('sync').onclick=()=>{refresh();refreshLimits()}
refreshLimits()
setInterval(refreshLimits,30000)
refresh()
setInterval(refresh,5000)
