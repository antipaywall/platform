import { rows, joint, files } from './records.json';
const $ = id => document.getElementById(id);

const [reports, tables, models, logs, sizes, sources, topics] = rows;
const urls = Object.fromEntries(sources.map(r => [r.source, r.url]));
const num = value => Number(value).toLocaleString('en-US');
const esc = s => String(s).replace(/[&<>"']/g, x => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[x]));
const icon = id => `<svg class="icon" aria-hidden="true"><use href="#${id}"/></svg>`;
const out = (url, text) => `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(text)} ${icon('diagonal')}</a>`;
const ref = (key, text = key) => out(urls[key], text);
const csvLink = (i, label = 'Download CSV') => {
  const name = files[i-1];
  return `<a class="csv" href="/research/claude/${name}" download="${name}">${icon('down')}${esc(label)}</a>`;
};
const pairs = xs => `<dl>${xs.map(([k,v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('')}</dl>`;
const slug = name => name.toLowerCase().replaceAll(' ', '-');
const modelHref = m => '#model/' + slug(m.model);
const reportFor = m => reports.find(r => r.filename === m.training_source);
const tableFor = m => tables.find(t => t.Claude_names.split(' + ').includes(m.model));
const tableURL = t => t.source + '#:~:text=' + encodeURIComponent(t.heading);
const hasTools = t => t?.hardware_software_field === 'Present';
const status = m => hasTools(tableFor(m)) ? 'Tools named' : tableFor(m) ? 'Tools not listed' : 'No matching table';
const pct = r => (100 * Number(r.loader_code_combined) / Number(r.loader_total)).toFixed(5);
const names = xs => xs.map(m => `<a class="chip model-chip" href="${modelHref(m)}">${esc(m.model)} ${icon('chev')}</a>`).join('');
const dual = models.filter(m => joint.includes(m.model));
const baseline = logs.filter(r => r.method_folder === 'base');
const sample = baseline.find(r => r.size_label === '800M');
const loss = logs.filter(r => r.training_loss_line === 'Yes').length;
const dialog = $('detail');
const title = document.title;
const archive = reports.map((r,i) => ({...r, index:i+1})).sort((a,b) => a.last_update.localeCompare(b.last_update));
const date = new Intl.DateTimeFormat('en-US',{dateStyle:'long',timeZone:'UTC'});
let currentReport = 0;
function showReport(step) {
  currentReport = (currentReport + step + archive.length) % archive.length;
  const report = archive[currentReport];
  const name = 'Claude ' + report.Claude_names.replace(' + ', ' & ');
  $('paperTitle').textContent = name;
  $('location').textContent = 'Section 2.3 / p. ' + report.section_2_3_page;
  $('paperDate').dateTime = report.last_update;
  $('paperDate').textContent = date.format(new Date(report.last_update));
  $('showReport').href = '#report/' + report.index;
  $('showReport').setAttribute('aria-label', 'Source details for ' + name);
  $('position').innerHTML = `${currentReport+1} / ${archive.length}<span class="sr">, ${esc(name)}, page ${report.section_2_3_page}</span>`;
  if (step && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
    const leaf = document.querySelector('#reports .leaf');
    leaf.getAnimations().forEach(a => a.cancel());
    leaf.animate([{translate: (step*7)+'px 3px',rotate:(step*1.2)+'deg',opacity:.8},
                  {translate:'0 0',rotate:'0deg',opacity:1}], {duration:220,easing:'ease-out'});
  }
}
$('prevReport').onclick = () => showReport(-1);
$('nextReport').onclick = () => showReport(1);
document.querySelector('#reports .pager').addEventListener('keydown',e=>{
  if (['ArrowLeft','ArrowRight'].includes(e.key)) {
    e.preventDefault();
    showReport(e.key==='ArrowLeft' ? -1 : 1);
  }
});
showReport(0);

$('matches').innerHTML = names(dual);

function indexOfRecords(id, records, placeholder, filters, renderRow, csvIndex) {
  const container = $(id+'-index');
  const select = ({label, values}) => `<select class="pf-select" aria-label="${label}">
    <option value="">${label}</option>${values.map(x => `<option>${esc(x)}</option>`).join('')}</select>`;
  container.innerHTML = `<div class="record-filters"><input type="search" placeholder="${placeholder}" aria-label="${placeholder}">
    ${filters.map(select).join('')}</div>
    <div class="counts"><span role="status"></span><button type="button">Clear filters</button>${csvLink(csvIndex,'Full CSV')}</div>
    <div class="list"></div>`;
  const input = container.querySelector('input');
  const controls = [...container.querySelectorAll('select')];
  const list = container.querySelector('.list');
  const count = container.querySelector('[role=status]');
  const clear = container.querySelector('button');
  function searchText(r) {
    if (id==='models') return 'Claude '+r.model;
    if (id==='research') return ['Record',r.record,r.size_label,r.method_folder,r.seed_folder,
                                 r.record_folder,r.tokenizer,r.config_blob,r.log_blob].join(' ');
    return r.source+' '+r.url;
  }
  function update() {
    const query = input.value.trim().toLowerCase();
    const filtered = records.filter(r =>
      searchText(r).toLowerCase().includes(query) &&
      controls.every((c,i) => !c.value || filters[i].field(r)===c.value));
    count.textContent = filtered.length+' of '+records.length;
    clear.hidden = !input.value && !controls.some(c=>c.value);
    list.innerHTML = filtered.map(renderRow).join('') || '<p>No matches. Try a different search.</p>';
    list.scrollTop = 0;
  }
  clear.onclick = () => {
    for (const c of [input,...controls]) c.value = '';
    update();
    input.focus();
  };
  input.oninput = update;
  controls.forEach(c=>c.onchange=update);
  update();
}
indexOfRecords('models',models,'Search model names',[
  {label:'All tool disclosures', values:[...new Set(models.map(status))], field:status}
], m=>dataRow(modelHref(m),m.model,status(m)),3);
indexOfRecords('research',logs,'Search logs',[
  {label:'All sizes', values:sizes.map(r=>r.size), field:r=>r.size_label},
  {label:'All methods', values:[...new Set(logs.map(r=>r.method_folder))], field:r=>r.method_folder}
], r=>dataRow('#record/'+r.record,`Record ${r.record} · ${r.size_label}`,r.method_folder+' / '+r.seed_folder),4);
indexOfRecords('sources',sources,'Search by name or website',[],s=>
  `<a class="item" href="${esc(s.url)}" target="_blank" rel="noopener noreferrer"><span><strong>${esc(s.source)}</strong>
     <small>${esc(new URL(s.url).hostname)}</small></span>${icon('diagonal')}</a>`,6);

const total = Number(sample.loader_total);
const web = Number(sample.loader_fineweb);
const code = Number(sample.loader_code_combined);
const groups = [
  ['Web text',web,'FineWeb-Edu'],
  ['Code',code,`${num(sample.loader_code_other)} general code batches + ${num(sample.loader_code_lisp)} Lisp batches`],
  ['Papers',total-web-code,'Remaining batches after subtracting web text and code']
];
$('composition').innerHTML = `<div class="bar" aria-hidden="true">${groups.map(([,v])=>`<i style="width:${100*v/total}%"></i>`).join('')}</div>
  <div class="choices">${groups.map(([name,v])=>`<button type="button"><span>${name}</span>${(100*v/total).toFixed(1)}%</button>`).join('')}</div>
  <div id="formula" role="status"></div>`;
const choices = [...$('composition').querySelectorAll('button')];
function showGroup(i) {
  choices.forEach((b,n) => b.setAttribute('aria-pressed',i===n));
  const [name,n,note] = groups[i];
  $('formula').innerHTML = `<strong>${name}</strong> · ${note}<code>${num(n)} ÷ ${num(total)} = ${(100*n/total).toFixed(5)}%</code>`;
}
choices.forEach((b,i)=>b.onclick=()=>showGroup(i));
showGroup(1);

const concepts = {
  'Pretraining data':['Which examples to learn from','Dataset preparation','Paper, p. 17'],
  'Tokenizers':['How to break text into pieces','Tokenizer code','Experiment settings'],
  'Model architectures':['How to build the model','Model code','Paper, p. 18'],
  'Optimizers':['How the model adjusts as it learns','Training code','PyTorch license'],
  'Scaling':['How much data a larger model needs','Scaling rule','Experiment logs']
};
$('comparison').innerHTML = topics.map(t => {
  const [description,first,second] = concepts[t.announced_area];
  return `<details><summary><span>${esc(t.announced_area)}<small>${description}</small></span></summary>
    <p>${esc(t.what_the_collaboration_used)}.</p><p>${esc(t.kind_of_evidence)}.</p>
    <div class="links">${out(t.primary_link,first)} ${out(t.additional_link,second)}</div></details>`;
}).join('');

$('instructions').innerHTML = `<p>Unzip the evidence and run these commands from the extracted folder. The first checks the seven CSV files offline with Python 3.9 or later.</p>
<pre><code>python3 verify_data.py
python3 verify_sources.py --sample 1
python3 verify_sources.py --all</code></pre>
<p>The second downloads the archive and one pair of research files. The last checks the archive, the pinned repository tree and all pairs. Install Poppler’s pdftotext for the text checks. Without it, the verifier checks file hashes and skips text extraction.</p>
<p>Save ${ref('Model tables','Anthropic’s model report')} as tables.html and run <strong>python3 verify_tables.py tables.html</strong> to check for changes. The scripts can’t establish what the reports omit. Read the original documents to evaluate the wording and check the licenses.</p>
<p><a href="#claim/reports">All 11 reports</a> · <a href="#claim/share">What the totals leave out</a> · <a href="#claim/progress">Research log counts</a></p>
<h3>Download individual tables</h3>
<div class="links">${['Training reports','Development tables','Matched models','Logs','Model sizes','Sources','Policy comparison'].map((label,i)=>csvLink(i+1,label)).join('')}</div>`;

function bar(r) {
  const code = Number(pct(r)), web = 100*r.loader_fineweb/r.loader_total;
  return `<div class="mix"><div class="bar" aria-hidden="true"><i style="width:${web}%"></i><i style="width:${code}%"></i></div>
  <div class="legend"><span>Web text ${web.toFixed(1)}%</span><span>Code ${code.toFixed(1)}%</span><span>Papers ${(100-web-code).toFixed(1)}%</span></div></div>`;
}
function reportDetails(r) {
  return `<h3>Training data summary</h3><p>Download the ${ref('Archive ZIP','original PDF bundle')} and open this file.</p>
    <code>${esc(r.filename)}</code>
    ${pairs([['Updated',r.last_update],['Open-source software','Section 2.3 · page '+r.section_2_3_page],
    ['Common Crawl','Section 2.1 · page '+r.section_2_1_page],['Total text, all sources','Over 10 trillion tokens · page '+r.volume_page],
    ['Share from open source','Not reported'],['Collection period',r.direct_crawl_window]])}
    <p>The total includes all kinds of text. The dates show when Anthropic collected material from the web.</p>
    <details><summary>Verify the PDF file (SHA-256)</summary><code>${r.sha256}</code><p>Compare this fingerprint with the file you downloaded. ${ref('11 reports','View the archive entry')}</p></details>`;
}
function tableDetails(t) {
  return t ? `<h3>Open-source tools</h3><p>${hasTools(t) ? 'Anthropic lists '+t.frameworks.replace(", Triton", " and Triton")+'.' : 'This table omits the software and hardware field. We can’t tell which tools Anthropic used.'}</p>
    <p>${out(tableURL(t),t.heading)}</p>` :
    `<h3>Open-source tools</h3><p>No table matched this exact name on the ${ref('Model tables','transparency page')} when reviewed. We can’t tell which tools Anthropic used.</p>`;
}
function dataRow(href,label,note) {
  return `<a class="item" href="${href}"><span><strong>${esc(label)}</strong><small>${esc(note)}</small></span>${icon('chev')}</a>`;
}
function claim(key) {
  const index = reports.map((r,i)=>dataRow('#report/'+(i+1),r.Claude_names,'Section 2.3 · p. '+r.section_2_3_page+' · '+r.last_update)).join('');
  const entries = {
    reports:['11 of 11 reports','Every report lists open-source software as part of the training data. Three reports cover two models each. That gives us 14 model names. The same material may appear in more than one report.',index+csvLink(1)],
    share:['0 of 11 give a percentage','Each report puts total training text above 10 trillion tokens. None says how much came from open-source software. We still don’t know Claude’s percentage.',
       `<p>Check sections 1.3, 2.1 and 2.3 in the ${ref('Archive ZIP','source documents')}. The related study’s <a href="#claim/mix">15.1% calculation</a> applies only to its research data.</p>${index}${csvLink(1)}`],
    both:['Five models appear in both sets','We split shared reports and tables into individual model names. We counted an exact name match only when the report listed open-source software and the table named PyTorch, JAX and Triton.',
       `<div class="chips">${names(dual)}</div><h3>What about the other nine?</h3>
       <p>Seven tables leave out the tools. Two model names have no matching table. Any of those nine models could also use open-source tools.</p>
       ${dataRow('#claim/tables','All development tables','12 of 19 name the tools')}${csvLink(3)}`],
    tables:['12 of 19 tables name tools','The 19 tables cover 20 names. Opus 4 and Sonnet 4 share a table. Every table with the development field lists PyTorch, JAX and Triton. Together they cover 13 names.',
       `<p>Only five of those names also have a training report in this set. The separate ${ref('Claude 3','Claude 3 card')} describes these tools specifically for training.</p>
       ${tables.map((t,i)=>dataRow('#table/'+(i+1),t.Claude_names,hasTools(t)?t.frameworks:'Field omitted')).join('')}${csvLink(2)}`],
    mix:['15.1% of prepared batches','This AE Studio study with Anthropic used an 800-million-parameter research model. A batch is a group of training examples. This figure counts those prepared from code. Individual experiments can use only part of that mix.',
       `${bar(sample)}<h3>Using the training log</h3>${calculation(sample)}
        <p>All three 800M baselines give the same counts.</p><div class="chips">${baseline.filter(r=>r.size_label==='800M').map(r=>`<a class="chip model-chip" href="#record/${r.record}">Record ${r.record} ${icon('chev')}</a>`).join('')}</div>
        <h3>Using the research paper</h3><p>${ref('Table 2','Table 2')} gives 2.4 billion non-Lisp code tokens plus 40 million Lisp tokens, or approximately 2.44 billion code tokens. The paper rounds these numbers. ${ref('The Stack','The Stack')} targeted permissively licensed code. We did not audit each file’s license.</p>
        <h3>Using the settings</h3><p>Code makes up 15% of the main collection and 25% of a second collection one hundredth its size. ${ref('Config','See settings')}</p><code>(0.15 + 0.01 × 0.25) ÷ 1.01 ≈ 15.099%</code>
        <p>${ref('Anthropic study note','Anthropic’s research note')} says the method had yet to be used on production models when the study was published.</p>`],
    progress:['100 pairs of public files','We paired each configuration with the log in the same folder. These are records, including follow-up work. We can’t count them as 100 independently completed models.',
       `${pairs([['GPT-Neo tokenizer',logs.filter(r=>r.tokenizer==='EleutherAI/gpt-neo-125M').length],['PyTorch compiler marker',logs.filter(r=>r.torch_compile_completion_logged==='Yes').length],['Training loss line',loss],['Literal “Finished.” marker',logs.filter(r=>r.explicit_finished_phrase==='Yes').length],['Baseline last step matched',baseline.filter(r=>r.planned_baseline_step===r.last_observed_baseline_step).length+' of '+baseline.length]])}
        <p>Only the baseline records were checked against planned steps. Training loss and finish messages vary by method.</p>
        <h3>Records by model size</h3>${pairs(sizes.map(s=>[s.size,s.records+' records · '+s.baseline_records+' baseline']))}
        <div class="links">${ref('Scaling records','Pinned records')} ${csvLink(5,'Summary CSV')} ${csvLink(4,'All records')}</div>`],
    pythia:['Nearly 149 billion tokens by step 71,000','In another joint study, researchers could begin with a saved copy of EleutherAI’s Pythia 6.9B model partway through training. The model had already processed about half its scheduled training text.',
       `${pairs([['Checkpoint',ref('Pythia study','Step 71,000 · p. 5')],['Tokens per step',ref('Pythia batch size','2,097,152')],['Scheduled steps',ref('EleutherAI schedule','143,000')]])}
        <code>71,000 × 2,097,152 = ${num(71000 * 2097152)} tokens</code>
        <p>This is earlier work captured in the model. It gives no estimate of the money saved or of Claude’s training data.</p>
        <div class="links">${ref('Pythia collaboration','Study overview')} ${ref('Checkpoint metadata','Saved version')}</div>`]
  };
  const entry = Object.hasOwn(entries,key) ? entries[key] : null;
  return entry && ['Evidence explained',entry[0],`<p>${entry[1]}</p>${entry[2]}`];
}
function calculation(r) {
  return `<code>(${num(r.loader_code_other)} other code + ${num(r.loader_code_lisp)} Lisp) ÷ ${num(r.loader_total)} total batches = ${pct(r)}%</code>
    <div class="links">${out(r.log_batches,'Batch counts')} ${ref('Batch units','Units')} ${ref('Batches','Loader code')}</div>`;
}
function record(r) {
  const base = r.method_folder==='base';
  return ['AE Studio research experiment',`Record ${r.record} · ${r.size_label}`,`<p>${r.method_folder} / ${r.seed_folder} / ${r.record_folder.slice(3)}</p>
  <h3>Prepared training mix</h3>${bar(r)}${calculation(r)}
  <p>The log shows what was available. Training methods can select only a subset. ${ref('Table 2','Data sources')}</p>
  ${pairs([['Tokenizer',out(r.config_tokenizer,r.tokenizer)],['PyTorch marker',out(r.log_compiler,r.torch_compile_completion_logged)],
     ['Training loss line',r.training_loss_line],['“Finished.” marker',r.explicit_finished_phrase],
     ['Web batches',num(r.loader_fineweb)],['Paper batches',num(r.loader_total-r.loader_fineweb-r.loader_code_combined)]])}
  ${base ? `<h3>Baseline steps</h3><p>${num(r.planned_baseline_step)} planned · ${out(r.last_baseline_step_log,num(r.last_observed_baseline_step)+' last observed')}</p>
  <p>Capacity for code tokens uses ${out(r.baseline_batch_settings,'batch settings')} and the configured sequence length.</p><code>${num(r.loader_code_combined)} × ${r.baseline_num_gpus} GPUs × ${r.baseline_micro_batch_size} sequences × ${num(r.baseline_context)} positions = ${num(r.baseline_code_token_capacity)}</code>` : ''}
  <details><summary>Check Git file identifiers</summary><p>Configuration</p><code>${r.config_blob}</code><p>Training log</p><code>${r.log_blob}</code></details>
  ${dataRow('#claim/progress','How we counted the records','All seven model sizes')}${csvLink(4)}`];
}
function detail(key,value) {
  if (key==='claim') return claim(value);
  if (key==='model') {
    const m=models.find(m=>slug(m.model)===value);
    if (m) return ['Claude model',m.model,`<p>Anthropic lists open-source software in this model’s training data. It doesn’t say how much.</p>${tableDetails(tableFor(m))}${reportDetails(reportFor(m))}${csvLink(3)}`];
  }
  const i = Number(value)-1;
  if (key==='report' && reports[i]) return ['Training report',reports[i].Claude_names,reportDetails(reports[i])];
  if (key==='table' && tables[i]) return ['Development table',tables[i].Claude_names,tableDetails(tables[i])+csvLink(2)];
  if (key==='record' && logs[i]) return record(logs[i]);
}



const local = location.protocol === 'file:';
$('copy').querySelector('span').textContent = local ? 'Copy record ID' : 'Copy link';
let previousFocus, origin = '', returnScroll;
function render() {
  const [route,arg] = location.hash.slice(1).split('/');
  const data = arg && detail(route,arg);
  if (data) {
    if (!dialog.open) {
      previousFocus = document.activeElement;
      returnScroll = window.scrollY;
    }
    $('kind').textContent = data[0];
    $('details').innerHTML = `<h2 id="dialog-title">${esc(data[1])}</h2>${data[2]}`;
    $('feedback').textContent = '';
    if (!dialog.open) dialog.showModal();
    dialog.scrollTop = 0;
    $('dismiss').focus({preventScroll:true});
    document.title = data[1] + ' — ' + title;
    return;
  }
  document.title = title;
  if (dialog.open) {
    dialog.close();
    if (location.hash===origin) {
      window.scrollTo(0,returnScroll);
      previousFocus?.focus({preventScroll:true});
      return;
    }
  }
  origin = location.hash;
  if (['models','model-search','research','sources','audit','methods','policy','checkpoint','mix','reports'].includes(route)) {
    const section = $(route);
    if (section.tagName==='DETAILS') section.open = true;
    if (route==='models') $('model-search').open = true;
    section.scrollIntoView();
  }
  if (['article','overview','content'].includes(route)) window.scrollTo(0,0);
}
function dismiss() {
  history.replaceState(null,'',origin || location.href.split('#')[0]);
  render();
}
$('dismiss').onclick=dismiss;
dialog.addEventListener('cancel',e=>{e.preventDefault();dismiss();});
dialog.addEventListener('click',e=>{
  const b=dialog.getBoundingClientRect();
  if (e.target===dialog && (e.clientX<b.left || e.clientX>b.right || e.clientY<b.top || e.clientY>b.bottom)) dismiss();
});
$('copy').onclick=async ()=>{
  const value = local ? location.hash : location.href;
  try {
    await navigator.clipboard.writeText(value);
    $('feedback').textContent = local ? 'Record ID copied' : 'Link copied';
  } catch {
    $('feedback').textContent=value;
  }
};
document.querySelector('.investigation').classList.add('interactive');
window.addEventListener('hashchange',render);
render();
