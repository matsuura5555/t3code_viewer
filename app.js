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
let daily = []
function drawUsage(){
  const start = new Date()
  const days = Number($('period').value)
  start.setDate(start.getDate() - days + 1)
  const since = [start.getFullYear(),start.getMonth()+1,start.getDate()].map(n=>String(n).padStart(2,'0')).join('-')
  const fmt = n => n.toLocaleString('ja-JP')
  $('usageCards').innerHTML = Object.entries(providers).map(([id,name])=>{
    let input=0, output=0, measured=0, missing=0
    for(const row of daily){
      if(row.provider!==id || (days && (!row.day || row.day<since))) continue
      if(row.archived && !$('includeArchived').checked) continue
      input+=row.input
      output+=row.output
      measured+=row.measured
      missing+=row.missing
    }
    const total = measured ? fmt(input+output)+' tok' : missing ? '未計測' : '記録なし'
    return `<div class="usageCard"><b>${name}</b><span>${fmt(measured)}ターン計測${missing?' · 未計測 '+fmt(missing)+'件':''}</span>
      <strong>${total}</strong><div>${measured?'入力 '+fmt(input)+'　出力 '+fmt(output):'入力 —　出力 —'}</div></div>`
  }).join('')
}
$('period').onchange = $('includeArchived').onchange = drawUsage
function draw(){
  $('usagePanel').hidden = view!==0
  if(view===0) drawUsage()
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
      daily=data.daily || []
      nodes=data.nodes
      projects=data.projects
      byId=new Map(nodes.map(n=>[n.id,n]))
      draw()
      last=raw
    }
    else if(view===0) drawUsage()
    $('notice').textContent=''
    $('sync').textContent='↻  '+new Date().toLocaleTimeString('ja-JP')+' 更新 · 5秒ごと'
  }catch{
    $('notice').textContent='データを取得できません。T3 Code とビューアーの起動状態をご確認ください。表示中の情報は最新ではありません。'
    $('sync').textContent='再試行'
  }finally{busy=false}
}
$('sync').onclick=refresh
refresh()
setInterval(refresh,5000)

