import { createHash } from 'node:crypto'

// Only these fields enter the portable report. Paths are relative to the extracted delivery.
function localFile(value: unknown) {
  if (typeof value !== 'string' || /[\\:\p{Cc}]/u.test(value)) return ''
  const pieces = value.split('/')
  if (pieces.some(s => !s || s === '.' || s === '..')) return ''
  return './' + pieces.map(encodeURIComponent).join('/')
}

function project(item: object) {
  const row = item as Record<string, unknown>
  const str = (key: string) => String(row[key] ?? '')
  return {
    supplier:str('supplier'), sku:str('sku'), variant:str('variant'), role:str('role'),
    position:str('position'), status:str('status'), reason:str('reason'), source:str('inputRow'),
    type:str('type'), width:str('width'), height:str('height'), bytes:Number(row.bytes) || 0,
    part:localFile(row.part), path:localFile(row.path), hash:str('sha256')
  }
}
type Entry = ReturnType<typeof project>

// Serialized as the single executable script. Never interpret data as HTML or code.
function browse() {
  const get = (id: string) => document.getElementById(id)!
  const {rows, images}: {rows: Entry[], images: Record<string, string>} =
    JSON.parse(get('inventory').textContent!)
  const el = <T extends keyof HTMLElementTagNameMap>(tag:T, text='', cls='') => {
    const node = document.createElement(tag)
    node.className = cls
    node.textContent = text
    return node
  }
  const label = (s:string) => s.charAt(0).toUpperCase() + s.slice(1).replaceAll('_',' ')
  const sku = get('sku') as HTMLInputElement
  const filters = (['supplier','status','role'] as const).map(key => {
    const input = get(key) as HTMLSelectElement
    const options = [...new Set(rows.map(row=>row[key]).filter(Boolean))].sort()
    for (const v of options) input.add(new Option(key === 'status' ? label(v) : v, v))
    input.disabled = !options.length
    return {key, input}
  })
  sku.disabled = !rows.some(row=>row.sku)
  const list = get('list')
  const next = get('more') as HTMLButtonElement
  const form = get('filters') as HTMLFormElement
  let results = rows
  let shown = 0

  function render(row: Entry) {
    const card = el('li')
    const kind = (row.type.split('/').pop() || 'File').toUpperCase()
    const preview = el('div', '', 'preview')
    if (Object.hasOwn(images,row.hash)) {
      const image = el('img')
      image.src = images[row.hash]
      image.alt = ''
      preview.append(image)
    } else {
      preview.textContent = row.path ? kind.slice(0,6) : '—'
      if (!row.path) preview.classList.add('empty')
    }
    const body = el('div')
    const heading = el('div','','line')
    const title = [row.sku, row.variant].filter(Boolean).join(' / ') || 'Row ' + row.source
    const badge = el('span',label(row.status),'badge')
    badge.dataset.status = row.status
    heading.append(el('h3',title),badge)
    const description = [row.supplier, row.role && label(row.role), row.position && '#' + row.position]
    body.append(heading, el('div',description.filter(Boolean).join(' · '),'desc'))
    const info = [row.type && kind, row.width && row.height && row.width+' × '+row.height,
      row.bytes && row.bytes.toLocaleString('en-US')+' B'].filter(Boolean)
    if (info.length) body.append(el('div',info.join(' · '),'info'))
    if (row.reason) body.append(el('div',label(row.reason),'reason'))
    if (row.path) {
      const link = el('a',decodeURIComponent(row.path.slice(2)))
      link.href = row.path
      link.download = ''
      body.append(link)
    }
    if (row.part) body.append(el('small',decodeURIComponent(row.part.slice(2))))
    card.append(preview,body)
    return card
  }

  function more() {
    const batch = results.slice(shown,shown+48)
    list.append(...batch.map(render))
    shown += batch.length
    get('count').textContent = shown + ' of ' + results.length + (results.length===1 ? ' record' : ' records')
    next.hidden = shown === results.length
    get('none').hidden = results.length > 0
  }
  function apply() {
    const query = sku.value.trim().toLowerCase()
    results = rows.filter(row => row.sku.toLowerCase().includes(query) &&
      filters.every(({key,input}) => !input.value || row[key]===input.value))
    list.replaceChildren()
    shown = 0
    more()
  }
  form.onsubmit = e => e.preventDefault()
  form.oninput = apply
  get('clear').onclick = () => { form.reset(); apply() }
  next.onclick = more
  apply()
}

const css = `
*{box-sizing:border-box}
body{margin:0;background:#f6f7f3;color:#162f2d;font:15px/1.45 "Open Sans",Arial,sans-serif;overflow-wrap:anywhere}
main,nav{width:min(1100px,92%);margin:auto}
header{background:#113d37;color:white}
nav,.line,.intro{display:flex;align-items:center;justify-content:space-between;gap:10px}
nav{height:64px}
.brand{display:flex;align-items:center;gap:9px;font-weight:700;font-size:20px;letter-spacing:-.8px}
a,button{color:#096555;font-weight:600;text-underline-offset:3px}
nav a{font-size:13px;color:#dcf5da;padding:10px 0}
main{padding:22px 0 48px}
h1,h2,h3,p,dl{margin:0}
h1{font-size:clamp(29px,4vw,42px);letter-spacing:-.045em;line-height:1.2}
h2{font-size:21px;letter-spacing:-.6px}
h3{font-size:17px;letter-spacing:-.4px}
p{color:#506662;font-size:13px;margin:8px 0}
dl{margin:20px 0;display:grid;grid-template-columns:1fr 1fr;gap:16px;padding:16px 18px;background:#e1eee6;border-radius:12px}
dt,label,small,.info,#count{color:#485f59;font-size:13px}
dd{margin:0;font-size:26px;font-weight:650;letter-spacing:-1px;line-height:1.25}
dl div:last-child dd,.reason{color:#8c421f}
details{margin-bottom:20px;font-size:14px}
summary{cursor:pointer;color:#095f50;font-weight:600}
details a{display:inline-block;margin:8px 16px 0 0}
form{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px;margin:12px 0}
label{font-weight:600}
input,select,button{font:inherit;border:1px solid #b8c8c1;background:white;border-radius:7px;height:44px;cursor:pointer}
input,select{display:block;width:100%;margin-top:5px;padding:0 9px;color:#162f2d;font-size:15px;font-weight:400}
input{cursor:text}
button{padding:0 14px;font-size:14px;font-weight:600}
button:hover{background:#e1eee6}
:focus-visible{outline:3px solid #1680d3;outline-offset:2px}
#clear{background:transparent;border:0;padding:0 3px;text-decoration:underline;text-underline-offset:3px}
#more{margin:12px auto}
ul{display:grid;grid-template-columns:minmax(0,1fr);gap:12px;margin:8px 0;padding:0;list-style:none}
li{display:grid;grid-template-columns:68px minmax(0,1fr);gap:14px;align-items:start;background:white;border:1px solid #dce4de;border-radius:11px;padding:14px}
.preview{aspect-ratio:1;display:grid;place-items:center;overflow:hidden;background:#edf1f3;color:#345468;font-weight:700;letter-spacing:.3px;border-radius:7px}
.empty{border:1px dashed #c5d2cb;background:#f6f7f3;color:#7c928b}
img{width:100%;height:100%;object-fit:contain}
.badge{font-weight:600;font-size:12px;color:#305675;background:#edf1f9;padding:3px 8px;border-radius:20px}
[data-status=accepted]{background:#e1f4e7;color:#11603c}
[data-status=missing],[data-status=rejected]{background:#fff0e5;color:#924116}
.desc{font-size:14px;margin:2px 0}
.reason,li a,small{font-size:13px;display:block;margin-top:4px}
li a{width:fit-content}
small{font-size:12px}
@media(min-width:720px){
main{padding-top:34px}
dl{grid-template-columns:repeat(4,1fr);padding:22px 26px;margin:24px 0 16px}
dl div+div{border-left:1px solid #c3d7cd;padding-left:24px}
dd{font-size:32px}
form{grid-template-columns:repeat(4,minmax(0,1fr));gap:16px}
ul{grid-template-columns:repeat(2,minmax(0,1fr));gap:16px}
li{padding:18px;grid-template-columns:clamp(76px,8vw,110px) minmax(0,1fr);gap:18px}
}
`

export function renderReview(summary:Record<string,unknown>, entries:readonly object[], thumbnails:Record<string,string>):string {
  const rows = entries.map(project)
  const images:Record<string,string> = Object.create(null)
  let remaining = 10_000_000
  for (const {hash,path} of rows) {
    if (!path || !hash || Object.hasOwn(images,hash)) continue
    const preview = thumbnails[hash]
    if (typeof preview !== 'string' || preview.length > remaining || !/^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/.test(preview)) continue
    images[hash] = preview
    remaining -= preview.length
  }
  const data = JSON.stringify({rows,images}).replaceAll('<','\\u003c').replaceAll('>','\\u003e').replaceAll('&','\\u0026')
  const script = '('+browse.toString()+')()'
  const digest = createHash('sha256').update(script).digest('base64')
  const count = (n:unknown) => typeof n==='number' && Number.isSafeInteger(n) ? n.toLocaleString('en-US') : '—'
  const catalog = summary.expected != null
  const metrics = catalog
    ? [['Unique files',count(summary.files)],['Required positions',count(summary.usable)+' / '+count(summary.expected)],
      ['Ready products',count(summary.ready)+' / '+count(summary.products)],['Open issues',count(summary.issues)]]
    : [['Unique files',count(summary.files)],['Successful links',count(summary.successfulReferences)],
      ['Duplicates',count(rows.filter(r=>r.status==='duplicate').length)],['Rejected or pending',count(rows.filter(r=>['rejected','pending'].includes(r.status)).length)]]
  const maxFee=(summary.nextRepairEstimate as {maxMicroUsd?:number}|undefined)?.maxMicroUsd
  const estimateLine=typeof maxFee==='number'&&Number.isSafeInteger(maxFee)&&maxFee>=0
    ?'<p>Estimated archive rebuild for the next repair · up to $'+(maxFee/1e6).toFixed(3)+(summary.billing==='pay-per-event'?'':' (simulated)')+'. New files are priced separately.</p>':''
  const parts = Array.isArray(summary.parts) ? summary.parts.map(p=>p?.name).filter(name=>typeof name==='string' && /^part-[0-9]+\.zip$/.test(name)) : []
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'sha256-${digest}'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Delivery review · GrandFork</title><style>${css}</style></head>
<body><header><nav><span class="brand">
<svg width="29" height="30" viewBox="0 0 30 30" aria-hidden="true">
<path fill="none" stroke="#b0ed9e" stroke-width="4" d="M4 3v7q0 6 11 6t11-6V3M15 3v25"/></svg>GrandFork</span>
<a href="./manifest.csv" download>Manifest CSV ↓</a></nav></header>
<main><h1>${catalog?'Catalog':'Delivery'} review</h1>
<p>${catalog?'Required positions count usable files, including retained originals.':'Standard delivery · Product coverage requires a catalog master and rules.'}</p>
<dl>${metrics.map(([name,value])=>`<div><dt>${name}</dt><dd>${value}</dd></div>`).join('')}</dl>
${estimateLine}
<details><summary>How to open the files${parts.length?' · '+parts.length+' ZIP '+(parts.length===1?'part':'parts'):''}</summary>
<p>Extract all ZIP parts into the folder containing this report. Keep the folder structure and the original manifest.csv beside review.html. Skip any prompts to overwrite the manifest. Select a filename to save the original.</p>
${parts.map(name=>`<a href="./${name}" download>${name} ↓</a>`).join('')}</details>
<noscript>Enable JavaScript for local filters or download the manifest CSV above.</noscript>
<section aria-labelledby="heading">
<div class="intro"><h2 id="heading">File inventory</h2><button id="clear" type="button">Clear filters</button></div>
<form id="filters"><label>Supplier<select name="supplier" id="supplier"><option value="">All suppliers</option></select></label>
<label>SKU<input type="search" name="sku" id="sku" placeholder="Search SKU"></label>
<label>Status<select name="status" id="status"><option value="">All statuses</option></select></label>
<label>Role<select name="role" id="role"><option value="">All roles</option></select></label></form>
<span id="count" role="status"></span><ul id="list"></ul><p id="none" hidden>No matching records.</p>
<button type="button" id="more" hidden>Show more records</button></section></main>
<script type="application/json" id="inventory">${data}</script><script>${script}</script></body></html>`
}
