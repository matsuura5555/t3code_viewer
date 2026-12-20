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
function quotaRow(label, quota){
  if(!quota) return `<div class="quota">${label}<span>情報なし</span></div>`
  const expired = quota.reset && quota.reset*1000 <= Date.now()
  if(expired) return `<div class="quota">${label}<span>更新待ち</span></div>`
  const minutes = Math.ceil((quota.reset*1000-Date.now())/60000)
  const remaining = [minutes>=1440?Math.floor(minutes/1440)+'日':'',
    minutes>=60?Math.floor(minutes%1440/60)+'時間':'',minutes%60+'分'].join('')
  const reset = quota.reset ? dateLabel(quota.reset)+' リセット（あと'+remaining+'）' : 'リセット日時なし'
  return `<div class="quota">${label}<strong>${esc(quota.left)}%</strong><span>${reset}</span>
    <progress aria-label="${label}の残り" max="100" value="${esc(quota.left)}"></progress></div>`
}
let checking = false
async function refreshLimits(){
  if(checking || view!==0) return
  checking=true
  try{
    const res=await fetch('/limits',{headers:{'X-Viewer':'limits'}})
    if(!res.ok) throw Error()
    const data=await res.json()
    $('usageCards').innerHTML=Object.entries(providers).map(([id,name])=>{
      const item=data[id]
      const groups=(item.groups||[]).map(g=>
        `${g.name?'<h4>'+esc(g.name)+'</h4>':''}${quotaRow('5時間',g['5h'])}${quotaRow('週間',g.weekly)}`
      ).join('')
      return `<div class="usageCard"><div class="usageHead"><b>${name}</b>
        <span>${item.checked?dateLabel(item.checked)+' 取得':''}</span></div>
        ${groups||esc(item.error||'情報なし')}</div>`
    }).join('')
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
