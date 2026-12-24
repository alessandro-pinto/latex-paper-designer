(() => {
  'use strict';
  const vscode = acquireVsCodeApi();
  let symbols = createPaperSymbols();
  let PM = null, schema = null, view = null, model = null, selectedUid = null, pendingUid = null, activeCommentId = null, pendingCommentId = null;
  let saveTimer = null, modal = null, lastSelection = null, selectedNodeType = '';
  let rightTab = 'comments', showResolved = false, commentDraft = null, selectionFrame = null;
  let modalCancel = null, modalReturnFocus = null;
  const replyDrafts = new Map();
  const collapsedTodos = new Set();
  let updateTodos = null, pendingTodoIndex = null, contextPosition = null;
  const diagramPreviews = new Map();
  let mathScanTimer = null, mathObserver = null, mathTypesetChain = Promise.resolve();
  const pendingMathNodes = new Set();
  let editGeneration = 0, lastSyncedGeneration = 0;
  let spellCheckEnabled = true;
  let spellDictionary = null, spellDictionaryReady = false, spellLoadPromise = null, spellIndex = null;
  const spellIgnored = new Set(), projectSpellWords = new Set();
  const savedWebviewState = vscode.getState?.() || {};
  const PAPER_FONT_PRESETS = [
    {id:'georgia',label:'Georgia',css:'Georgia, "Times New Roman", serif'},
    {id:'times',label:'Times New Roman',css:'"Times New Roman", Times, serif'},
    {id:'palatino',label:'Palatino',css:'Palatino, "Palatino Linotype", "Book Antiqua", serif'},
    {id:'charter',label:'Charter',css:'Charter, "Bitstream Charter", "Sitka Text", serif'},
    {id:'system-serif',label:'System Serif',css:'ui-serif, serif'},
    {id:'system-sans',label:'System Sans Serif',css:'ui-sans-serif, system-ui, sans-serif'},
    {id:'vscode-editor',label:'VS Code Editor Font',css:'var(--vscode-editor-font-family, ui-monospace, monospace)'}
  ];
  const paperFontIds = new Set(PAPER_FONT_PRESETS.map(x=>x.id));
  const BUILTIN_THEOREM_NAMES = Object.freeze({theorem:'Theorem',lemma:'Lemma',proposition:'Proposition',corollary:'Corollary',definition:'Definition',example:'Example',remark:'Remark',proof:'Proof',assumption:'Assumption',axiom:'Axiom',conjecture:'Conjecture',claim:'Claim'});
  let paperFontId = normalizePaperFontId(savedWebviewState.paperFontId);
  let paperFontSize = normalizePaperFontSize(savedWebviewState.paperFontSize);
  let paperWidth = normalizePaperWidth(savedWebviewState.paperWidth);
  const PANE_LIMITS = {leftMin:140,rightMin:180,leftMax:520,rightMax:620,centerMin:360,splitters:12};
  let paneWidths = {
    left: Number(savedWebviewState.paneWidths?.left) || 220,
    right: Number(savedWebviewState.paneWidths?.right) || 300
  };
  const $ = s => document.querySelector(s);
  const send = m => vscode.postMessage(m);
  applyPaperAppearance();

  document.addEventListener('keydown',event=>{
    if(!modal)return;
    if(event.key==='Escape'){event.preventDefault();event.stopPropagation();cancelModal();return;}
    if(event.key!=='Tab')return;
    const items=[...modal.querySelectorAll('button:not([disabled]),input:not([disabled]),textarea,select:not([disabled]),[tabindex="0"]')].filter(item=>!item.hidden&&item.getClientRects().length);
    if(!items.length)return;
    const first=items[0],last=items[items.length-1];
    if(event.shiftKey&&document.activeElement===first){event.preventDefault();last.focus();}
    else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first.focus();}
  });

  window.addEventListener('resize',()=>{const shell=document.querySelector('.shell');if(shell)applyPaneLayout(shell);scheduleSelectionPopover();});

  window.addEventListener('message', e => {
    const msg = e.data || {};
    if (msg.type === 'drawioPreview' && msg.previewUri && view) {
      diagramPreviews.set(msg.path, msg.previewUri);
      for (const image of view.dom.querySelectorAll('img[data-drawio]')) {
        if (image.dataset.drawio === msg.path) image.src = msg.previewUri;
      }
    }
    if (msg.type === 'addTodo' && view) {
      editTodo(contextPosition ?? view.state.selection.head);
      contextPosition = null;
    }
    if (msg.type === 'model') {
      contextPosition = null;
      diagramPreviews.clear();
      const restore = msg.operation?.type === 'delete'
        ? captureDeleteViewState(msg.operation)
        : captureViewState();
      model = msg.model;
      symbols = createPaperSymbols(model.mathMacros);
      paperFontId = normalizePaperFontId(model.editorFont || paperFontId);
      paperFontSize = normalizePaperFontSize(model.editorFontSize || paperFontSize);
      paperWidth = normalizePaperWidth(model.editorWidth || paperWidth);
      applyPaperAppearance();
      applyProjectSpellWords(model);
      if (activeCommentId && !model.comments?.some(t => t.id === activeCommentId)) activeCommentId = null;
      if (PM) {
        renderApp(restore);
        requestAnimationFrame(() => {
          if (!pendingCommentId) return;
          const id = pendingCommentId;
          pendingCommentId = null;
          focusCommentById(id);
        });
      }
    }
    if (msg.type === 'editorAppearanceChanged') { paperFontId=normalizePaperFontId(msg.editorFont);paperFontSize=normalizePaperFontSize(msg.editorFontSize);paperWidth=normalizePaperWidth(msg.editorWidth);applyPaperAppearance();persistPaperAppearanceState(); }
    if (msg.type === 'saved' && Number(msg.generation || 0) >= editGeneration) setStatus('Saved');
    if (msg.type === 'blockAdded') { if(msg.fileRelative===model?.editingFileRelative)requestAnimationFrame(()=>selectUid(msg.uid)); }
    if (msg.type === 'saveRejected') { setStatus('Save blocked'); showReportedError('Paper Designer safety check', msg); }
    if (msg.type === 'operationError') {
      if (msg.fileRelative === model?.editingFileRelative && msg.generation === lastSyncedGeneration)
        lastSyncedGeneration = 0;
      setStatus('Error');
      showReportedError('Paper Designer error', msg);
    }
    if (msg.type === 'fatal') showReportedError('Paper Designer', msg);
  });

  window.addEventListener('prosemirror-runtime-error', event => {
    const detail = event && event.detail || {};
    send({ type:'runtimeError', message: detail.message || 'ProseMirror module loader failed.', stack: detail.stack || '' });
  }, { once:true });
  if (window.ProseMirrorModules) {
    try { start(window.ProseMirrorModules); }
    catch (error) { send({ type:'runtimeError', message: String(error && (error.message || error) || error), stack: String(error && error.stack || '') }); }
  } else window.addEventListener('prosemirror-runtime-ready', () => {
    try { start(window.ProseMirrorModules); }
    catch (error) { send({ type:'runtimeError', message: String(error && (error.message || error) || error), stack: String(error && error.stack || '') }); }
  }, { once:true });

  function start(modules) {
    PM = modules;
    schema = makeSchema();
    send({type:'ready'});
    void loadSpellDictionary();
    if (model) renderApp(null);
  }

  function makeSchema() {
    const { Schema } = PM['prosemirror-model'];
    const nodes = {
      doc: { content:'block*' },
      text: { group:'inline' },
      paragraph: { content:'inline*', group:'block', attrs:blockAttrs(), parseDOM:[{tag:'p'}], toDOM:n=>['p', blockDomAttrs(n), 0] },
      heading: {
        content:'inline*', group:'block', defining:true,
        attrs:{...blockAttrs(), level:{default:1}, command:{default:'section'}, shortTitle:{default:null}, label:{default:''}},
        parseDOM:headingCommands.map((command,level) => ({
          tag:level === 0 ? 'h1.pm-chapter' : 'h' + level, getAttrs:() => ({level,command})
        })),
        toDOM:n=>['h' + Math.max(1, n.attrs.level), {...blockDomAttrs(n), class:n.attrs.level === 0 ? 'pm-chapter' : '', 'data-command':n.attrs.command}, 0]
      },
      theorem: {
        content:'block*', group:'block', defining:true, selectable:true,
        attrs:{...blockAttrs(), env:{default:'theorem'}, optional:{default:''}, label:{default:''}, theoremLike:{default:true}},
        parseDOM:[{tag:'blockquote', getAttrs:dom=>({env:dom.dataset.env === 'quotation' ? 'quotation' : 'quote', theoremLike:false})}],
        toDOM:n=>isQuote(n.attrs.env)
          ? ['blockquote',{...blockDomAttrs(n),class:'pm-quote','data-env':n.attrs.env},0]
          : ['div',{...blockDomAttrs(n),class:'pm-theorem'},['div',{class:'pm-theorem-title',contenteditable:'false',title:'Click to select this environment and edit its properties'},theoremTitle(n)],['div',{class:'pm-theorem-body'},0]]
      },
      bullet_list: { content:'list_item+', group:'block', attrs:{...blockAttrs(), optional:{default:''}}, parseDOM:[{tag:'ul'}], toDOM:n=>['ul',blockDomAttrs(n),0] },
      ordered_list: { content:'list_item+', group:'block', attrs:{...blockAttrs(), optional:{default:''}, order:{default:1}}, parseDOM:[{tag:'ol',getAttrs:dom=>({order:Number(dom.getAttribute('start')||1)})}], toDOM:n=>['ol',{...blockDomAttrs(n),start:n.attrs.order===1?null:n.attrs.order},0] },
      list_item: { content:'paragraph block*', defining:true, parseDOM:[{tag:'li'}], toDOM:()=>['li',0] },
      display_math: { group:'block', atom:true, selectable:true, attrs:{...blockAttrs(), latex:{default:''}, env:{default:''}, delimiter:{default:'bracket'}, label:{default:''}, labelInBody:{default:false}}, toDOM:n=>['div',{...blockDomAttrs(n),class:'pm-math math-render',contenteditable:'false','data-latex':n.attrs.latex,'data-env':n.attrs.env||''},mathPreviewSource(n.attrs)] },
      algorithm: { group:'block', atom:true, selectable:true, attrs:{...blockAttrs(), env:{default:'algorithm'}, optional:{default:''}, caption:{default:''}, label:{default:''}, latex:{default:''}, displayText:{default:''}}, toDOM:n=>['div',{...blockDomAttrs(n),class:'pm-algorithm',contenteditable:'false'},['div',{class:'pm-algorithm-title'},...algorithmTitleDom(n)],algorithmBodyDom(n.attrs.latex||n.attrs.displayText||'Algorithm')] },
      table: { group:'block', atom:true, selectable:true, attrs:{...blockAttrs(), env:{default:'table'}, placement:{default:''}, caption:{default:''}, label:{default:''}, latex:{default:''}, tabularEnv:{default:''}, columnSpec:{default:''}}, toDOM:n=>tableDom(n) },
      figure: { group:'block', content:'inline*', defining:true, attrs:{...blockAttrs(), env:{default:'figure'}, placement:{default:'t'}, path:{default:''}, options:{default:'width=0.8\\linewidth'}, label:{default:''}, previewUri:{default:''}, drawio:{default:false}}, toDOM:n=>['figure',{...blockDomAttrs(n),class:'pm-figure'}, n.attrs.previewUri?['img',{src:n.attrs.previewUri,contenteditable:'false'}]:['div',{class:'pm-figure-missing',contenteditable:'false'}, n.attrs.path||'Figure'], ['figcaption',0], n.attrs.label?['div',{class:'pm-label',contenteditable:'false'},n.attrs.label]:['span',{style:'display:none'}]] },
      include: { group:'block', atom:true, selectable:true, attrs:{...blockAttrs(), command:{default:'input'}, target:{default:''}, resolvedPath:{default:''}}, toDOM:n=>['div',{...blockDomAttrs(n),class:'pm-include',contenteditable:'false',title:n.attrs.resolvedPath?'Open included file':'Included file could not be resolved'},`\\${n.attrs.command}{${n.attrs.target}}  ↗`] },
      raw_block: { group:'block', atom:true, selectable:true, attrs:{...blockAttrs(), latex:{default:''}}, toDOM:n=>['pre',{...blockDomAttrs(n),class:'pm-raw',contenteditable:'false'},n.attrs.latex] },
      inline_math: { inline:true, group:'inline', atom:true, selectable:true, attrs:{latex:{default:''},delimiter:{default:'paren'}}, parseDOM:[{tag:'span[data-pd-node="inline-math"]',getAttrs:dom=>({latex:dom.getAttribute('data-latex')||'',delimiter:dom.getAttribute('data-delimiter')||'paren'})}], toDOM:n=>['span',{class:'pm-inline-math math-render',contenteditable:'false','data-pd-node':'inline-math','data-latex':n.attrs.latex,'data-delimiter':n.attrs.delimiter||'paren'},`\\(${n.attrs.latex}\\)`] },
      reference: { inline:true, group:'inline', atom:true, selectable:true, attrs:{command:{default:'ref'},target:{default:''}}, parseDOM:[{tag:'span[data-pd-node="reference"]',getAttrs:dom=>({command:dom.getAttribute('data-command')||'ref',target:dom.getAttribute('data-target')||''})}], toDOM:n=>['span',{class:'pm-reference',contenteditable:'false','data-pd-node':'reference','data-command':n.attrs.command||'ref','data-target':n.attrs.target||''},referenceDisplay(n.attrs)] },
      citation: { inline:true, group:'inline', atom:true, selectable:true, attrs:{command:{default:'cite'},target:{default:''}}, parseDOM:[{tag:'span[data-pd-node="citation"]',getAttrs:dom=>({command:dom.getAttribute('data-command')||'cite',target:dom.getAttribute('data-target')||''})}], toDOM:n=>['span',{class:'pm-citation',contenteditable:'false','data-pd-node':'citation','data-command':n.attrs.command||'cite','data-target':n.attrs.target||'',title:('\\'+(n.attrs.command||'cite')+'{'+n.attrs.target+'}')},citationDisplay(n.attrs)] },
      label: { inline:true, group:'inline', atom:true, selectable:true, attrs:{value:{default:''}}, parseDOM:[{tag:'span[data-pd-node="label"]',getAttrs:dom=>({value:dom.getAttribute('data-value')||''})}], toDOM:n=>['span',{class:'pm-label-inline',contenteditable:'false','data-pd-node':'label','data-value':n.attrs.value||''},`#${n.attrs.value}`] },
      todo: {
        inline:true, group:'inline', atom:true, selectable:true,
        attrs:{body:{default:''}, options:{default:'inline'}},
        parseDOM:[{tag:'span[data-pd-node="todo"]', getAttrs:dom=>({
          body:dom.dataset.body || '', options:dom.getAttribute('data-options')
        })}],
        toDOM:n=>['span',{class:'pm-todo',contenteditable:'false','data-pd-node':'todo',
          'data-body':n.attrs.body,'data-options':n.attrs.options,title:'Click to edit TODO'},
          ['span',{class:'pm-todo-label'},'TODO'], ' ' + todoText(n.attrs.body)]
      },
      raw_inline: { inline:true, group:'inline', atom:true, selectable:true, attrs:{latex:{default:''}}, parseDOM:[{tag:'span[data-pd-node="raw-inline"]',getAttrs:dom=>({latex:dom.getAttribute('data-latex')||dom.textContent||''})}], toDOM:n=>symbols.rawInlineDom(n.attrs.latex || '') },
      hard_break: { inline:true, group:'inline', selectable:false, parseDOM:[{tag:'br'}], toDOM:()=>['br'] }
    };
    const marks = {
      strong: { attrs:{command:{default:'textbf'}}, parseDOM:[{tag:'strong'},{tag:'b'}], toDOM:()=>['strong',0] },
      emphasis: { attrs:{command:{default:'emph'}}, parseDOM:[{tag:'em'},{tag:'i'}], toDOM:()=>['em',0] },
      underline: { attrs:{command:{default:'underline'}}, parseDOM:[{tag:'u'}], toDOM:()=>['u',0] },
      smallcaps: { attrs:{command:{default:'textsc'}}, parseDOM:[{tag:'span.latex-smallcaps'}], toDOM:()=>['span',{class:'latex-smallcaps'},0] },
      code: { attrs:{command:{default:'texttt'}}, excludes:'_', parseDOM:[{tag:'code'}], toDOM:()=>['code',0] }
    };
    return new Schema({nodes,marks});
  }
  function blockAttrs(){return{uid:{default:''},fileRelative:{default:''}};}
  function blockDomAttrs(n){return{'data-uid':n.attrs.uid||'','data-file':n.attrs.fileRelative||''};}
  function theoremTitle(n){let x=theoremDisplayName(n.attrs.env);const num=n.attrs.label&&model?.references?.[n.attrs.label];if(num)x+=' '+num;if(n.attrs.optional)x+=` (${n.attrs.optional})`;return x;}
  function tableDom(n){
    const preview=parseTablePreview(n.attrs.latex||'');
    const children=[];
    const caption=preview.caption||n.attrs.caption||'';
    const captionDom=caption?['div',{class:'pm-table-caption'},['span',{class:'pm-table-caption-label'},tableCaptionLabel(n)],' ',...latexRichDom(caption)]:null;
    if(captionDom&&preview.captionBefore)children.push(captionDom);
    if(preview.rows.length){
      const body=['tbody'];
      for(const row of preview.rows){
        const tr=['tr'];
        for(const cell of row.cells){
          const attrs={};if(cell.colspan>1)attrs.colspan=cell.colspan;
          tr.push(['td',attrs,...latexRichDom(cell.text)]);
        }
        body.push(tr);
      }
      children.push(['div',{class:'pm-table-scroll'},['table',{class:'pm-table-grid'},body]]);
    }else children.push(['div',{class:'pm-table-empty'},'Table preview unavailable — double-click to edit LaTeX']);
    if(captionDom&&!preview.captionBefore)children.push(captionDom);
    return ['div',{...blockDomAttrs(n),class:'pm-table',contenteditable:'false',title:'Click to select; double-click to edit table LaTeX'},...children];
  }
  function tableCaptionLabel(n){let x='Table';const num=n.attrs.label&&model?.references?.[n.attrs.label];if(num)x+=' '+num;return x+'.';}
  function tableMetadataFromLatex(raw){
    const src=String(raw||'');const read=name=>{const re=new RegExp('\\\\'+name+'\\s*\\{','m');const m=re.exec(src);if(!m)return'';const brace=src.indexOf('{',m.index);const g=readClientGroup(src,brace);return g?.value||'';};
    const outer=/\\begin\s*\{(table\*?|tabular\*?|tabularx|longtable)\}\s*(?:\[([^\]]*)\])?/.exec(src);
    const tab=/\\begin\s*\{(tabular\*?|tabularx|longtable)\}/.exec(src);
    const pre=tab?tablePreambleFromSource(src,tab):{columnSpec:''};
    return{env:outer?.[1]||'table',placement:outer?.[2]||'',caption:read('caption'),label:read('label'),tabularEnv:tab?.[1]||'',columnSpec:pre.columnSpec||''};
  }
  function readClientOptionalGroup(text,start){
    let i=start||0;while(i<text.length&&/\s/.test(text[i]))i++;if(text[i]!=='[')return null;let depth=1,escaped=false;
    for(let j=i+1;j<text.length;j++){const ch=text[j];if(escaped){escaped=false;continue;}if(ch==='\\'){escaped=true;continue;}if(ch==='[')depth++;else if(ch===']'){depth--;if(depth===0)return{value:text.slice(i+1,j),start:i,end:j+1};}}return null;
  }
  function tablePreambleFromSource(src,begin){
    const env=begin?.[1]||'';let i=(begin?.index||0)+(begin?.[0]?.length||0),width='',columnSpec='';
    if(env==='tabular*'||env==='tabularx'){
      const widthGroup=readClientGroup(src,i);if(widthGroup){width=widthGroup.value;i=widthGroup.end;}
      const opt=readClientOptionalGroup(src,i);if(opt)i=opt.end;
      const cols=readClientGroup(src,i);if(cols){columnSpec=cols.value.trim();i=cols.end;}
    }else{
      const opt=readClientOptionalGroup(src,i);if(opt)i=opt.end;
      const cols=readClientGroup(src,i);if(cols){columnSpec=cols.value.trim();i=cols.end;}
    }
    return{width,columnSpec,bodyStart:i};
  }
  function parseTablePreview(raw){
    const src=String(raw||'').replace(/\r/g,'');const meta=tableMetadataFromLatex(src);
    const begin=/\\begin\s*\{(tabular\*?|tabularx|longtable)\}/.exec(src);if(!begin)return{...meta,rows:[],captionBefore:true};
    const env=begin[1];const pre=tablePreambleFromSource(src,begin);let start=pre.bodyStart;
    const endRe=new RegExp('\\\\end\\s*\\{'+env.replace(/\*/g,'\\*')+'\\}','g');endRe.lastIndex=start;const end=endRe.exec(src);let body=src.slice(start,end?end.index:src.length);
    body=body.replace(/\\caption\s*\{(?:[^{}]|\{[^{}]*\})*\}/g,'').replace(/\\label\s*\{[^{}]*\}/g,'');
    body=body.replace(/^[ \t]*\\(?:toprule|midrule|bottomrule|hline|addlinespace)(?:\[[^\]]*\])?[ \t]*$/gm,'')
      .replace(/^[ \t]*\\(?:cmidrule|cline)(?:\([^)]*\))?\s*\{[^}]*\}[ \t]*$/gm,'');
    const rows=splitTableTopLevel(body,'row').map(x=>x.trim()).filter(Boolean).map(text=>({cells:splitTableTopLevel(text,'cell').map(parseTableCell)}));
    const captionAt=src.search(/\\caption\s*\{/);
    return{...meta,rows,captionBefore:captionAt<0||captionAt<begin.index};
  }
  function splitTableTopLevel(text,mode){
    const out=[];let buf='',brace=0,i=0,math=null;
    const push=()=>{out.push(buf);buf='';};
    while(i<text.length){
      if(math){if(math==='$'&&text[i]==='$'&&text[i-1]!=='\\'){buf+=text[i++];math=null;continue;}if(math==='$$'&&text.startsWith('$$',i)){buf+='$$';i+=2;math=null;continue;}if(math==='\\)'&&text.startsWith('\\)',i)){buf+='\\)';i+=2;math=null;continue;}buf+=text[i++];continue;}
      if(text.startsWith('$$',i)){math='$$';buf+='$$';i+=2;continue;}if(text.startsWith('\\(',i)){math='\\)';buf+='\\(';i+=2;continue;}if(text[i]==='$'&&text[i-1]!=='\\'){math='$';buf+=text[i++];continue;}
      if(text[i]==='{'&&text[i-1]!=='\\'){brace++;buf+=text[i++];continue;}if(text[i]==='}'&&text[i-1]!=='\\'){brace=Math.max(0,brace-1);buf+=text[i++];continue;}
      if(brace===0&&mode==='cell'&&text[i]==='&'&&text[i-1]!=='\\'){push();i++;continue;}
      if(brace===0&&mode==='row'&&text.startsWith('\\\\',i)){
        // A row terminator may carry an optional vertical skip: \\[2pt].
        push();i+=2;while(i<text.length&&/[ \t]/.test(text[i]))i++;if(text[i]==='['){const close=text.indexOf(']',i+1);if(close>=0)i=close+1;}continue;
      }
      buf+=text[i++];
    }if(buf||!out.length)push();return out;
  }
  function parseTableCell(input){
    let text=String(input||'').trim().replace(/^\\(?:toprule|midrule|bottomrule|hline)\b\s*/,'');let colspan=1;
    const m=/^\\multicolumn\s*/.exec(text);if(m){const g1=readClientGroup(text,m[0].length);const g2=g1&&readClientGroup(text,g1.end);const g3=g2&&readClientGroup(text,g2.end);if(g1&&g2&&g3){colspan=Math.max(1,Number(g1.value)||1);text=g3.value+text.slice(g3.end);}}
    return{text:text.trim(),colspan};
  }

  function algorithmTitleDom(n){
    let x='Algorithm';const num=n.attrs.label&&model?.references?.[n.attrs.label];if(num)x+=' '+num;
    const out=[['span',{class:'pm-algorithm-heading'},x]];
    if(n.attrs.caption){out.push(' — ');out.push(...latexRichDom(n.attrs.caption));}
    return out;
  }

  function algorithmBodyDom(raw){
    const preview=parseAlgorithmPreview(raw);
    if(!preview.steps.length)return ['div',{class:'pm-algorithm-body'},['div',{class:'pm-algorithm-empty'},'Algorithm body']];
    return ['div',{class:'pm-algorithm-body'},...preview.steps.map((step,index)=>{
      const cls=['pm-algorithm-line',`pm-algorithm-${step.kind||'state'}`];
      if(step.end)cls.push('pm-algorithm-end');
      const row=['div',{class:cls.join(' '),style:`--alg-indent:${step.indent||0}`}];
      if(preview.numbered)row.push(['span',{class:'pm-algorithm-line-number'},step.numbered===false?'':String(step.number||index+1)]);
      const code=['span',{class:'pm-algorithm-code'}];
      if(step.keyword)code.push(['span',{class:'pm-algorithm-keyword'},step.keyword]);
      if(step.keyword&&step.content)code.push(' ');
      if(step.content)code.push(...latexRichDom(step.content));
      if(step.suffix)code.push(['span',{class:'pm-algorithm-keyword pm-algorithm-suffix'},` ${step.suffix}`]);
      if(code.length===1)code.push('\u00a0');
      row.push(code);return row;
    })];
  }

  function parseAlgorithmPreview(raw){
    const source=String(raw||'').replace(/\r/g,'');
    const numbered=/\\begin\s*\{algorithmic\*?\}\s*\[[^\]]*1[^\]]*\]/.test(source);
    const body=extractAlgorithmInner(source);
    const statements=algorithmLogicalStatements(body);
    const steps=[];let indent=0,lineNo=0;
    for(const statement of statements){
      const parsed=parseAlgorithmStatement(statement);
      if(parsed.beforeDedent)indent=Math.max(0,indent-1);
      const step={...parsed,indent};
      if(parsed.numberable!==false){lineNo++;step.number=lineNo;}else step.numbered=false;
      steps.push(step);
      if(parsed.afterIndent)indent++;
    }
    return{numbered,steps};
  }

  function extractAlgorithmInner(raw){
    const m=/\\begin\s*\{(algorithmic\*?|algorithmicx)\}(?:\[[^\]]*\])?/.exec(raw);
    if(m){const start=m.index+m[0].length;const endRe=new RegExp('\\\\end\\s*\\{'+m[1].replace(/\*/g,'\\*')+'\\}','g');endRe.lastIndex=start;const e=endRe.exec(raw);if(e)return raw.slice(start,e.index);return raw.slice(start);}
    return raw
      .replace(/\\begin\s*\{algorithm\*?\}(?:\[[^\]]*\])?/g,'')
      .replace(/\\end\s*\{algorithm\*?\}/g,'')
      .replace(/\\caption\s*\{(?:[^{}]|\{[^{}]*\})*\}/g,'')
      .replace(/\\label\s*\{[^{}]*\}/g,'');
  }

  function algorithmLogicalStatements(body){
    const lines=String(body||'').split(/\n/);const out=[];let current='';
    const starts=/^\\(?:Statex?|Require|Ensure|If|ElsIf|Else|EndIf|ForAll|For|EndFor|While|EndWhile|Procedure|EndProcedure|Function|EndFunction|Return|Call|KwData|KwResult|KwIn|KwOut|Input|Output|Repeat|Until)\b/i;
    const skip=/^\\(?:caption|label)\b/i;
    const push=()=>{const x=current.trim();if(x)out.push(x);current='';};
    for(let line of lines){line=line.trim();if(!line||/^%/.test(line))continue;if(skip.test(line))continue;
      if(starts.test(line)){push();current=line;}else if(current)current+=' '+line;else current=line;
    }push();return out;
  }

  function parseAlgorithmStatement(statement){
    let s=String(statement||'').trim();
    const m=/^\\([A-Za-z@]+)\b/.exec(s);if(!m)return{kind:'state',content:s,numberable:true};
    const cmd=m[1].toLowerCase(),tail=s.slice(m[0].length).trim();
    const grouped=()=>{const g=readClientGroup(tail,0);return g?{value:g.value,rest:tail.slice(g.end).trim()}:{value:tail,rest:''};};
    const control=(keyword,kind=cmd.toLowerCase(),suffix='')=>{const g=grouped();return{kind,keyword,content:[g.value,g.rest].filter(Boolean).join(' '),suffix,numberable:true};};
    if(cmd==='require'||cmd==='input')return{kind:'require',keyword:cmd==='require'?'Require:':'Input:',content:tail,numberable:false};
    if(cmd==='ensure'||cmd==='output')return{kind:'ensure',keyword:cmd==='ensure'?'Ensure:':'Output:',content:tail,numberable:false};
    if(cmd==='kwdata'||cmd==='kwin'){const g=grouped();return{kind:'require',keyword:'Input:',content:g.value,numberable:false};}
    if(cmd==='kwresult'||cmd==='kwout'){const g=grouped();return{kind:'ensure',keyword:'Output:',content:g.value,numberable:false};}
    if(cmd==='state'||cmd==='statex'){
      const r=/^\\Return\b\s*/i.exec(tail);return r?{kind:'return',keyword:'return',content:tail.slice(r[0].length),numberable:cmd!=='statex'}:{kind:'state',content:tail,numberable:cmd!=='statex'};
    }
    if(cmd==='return')return{kind:'return',keyword:'return',content:tail,numberable:true};
    if(cmd==='call')return{kind:'call',content:s,numberable:true};
    if(cmd==='if'){const x=control('if','if','then');x.afterIndent=true;return x;}
    if(cmd==='elsif'){const x=control('else if','elseif','then');x.beforeDedent=true;x.afterIndent=true;return x;}
    if(cmd==='else')return{kind:'else',keyword:'else',content:tail,beforeDedent:true,afterIndent:true,numberable:true};
    if(cmd==='endif')return{kind:'endif',keyword:'end if',content:tail,beforeDedent:true,end:true,numberable:true};
    if(cmd==='for'||cmd==='forall'){const x=control(cmd==='forall'?'for all':'for','for');x.afterIndent=true;return x;}
    if(cmd==='endfor')return{kind:'endfor',keyword:'end for',content:tail,beforeDedent:true,end:true,numberable:true};
    if(cmd==='while'){const x=control('while','while');x.afterIndent=true;return x;}
    if(cmd==='endwhile')return{kind:'endwhile',keyword:'end while',content:tail,beforeDedent:true,end:true,numberable:true};
    if(cmd==='repeat')return{kind:'repeat',keyword:'repeat',content:tail,afterIndent:true,numberable:true};
    if(cmd==='until'){const x=control('until','until');x.beforeDedent=true;return x;}
    if(cmd==='procedure'||cmd==='function'){
      const g1=readClientGroup(tail,0);const rest=g1?tail.slice(g1.end).trim():'';const g2=readClientGroup(rest,0);const args=g2?g2.value:rest;
      return{kind:cmd.toLowerCase(),keyword:cmd.toLowerCase(),content:`${g1?.value||''}${args?`(${args})`:''}`,afterIndent:true,numberable:true};
    }
    if(cmd==='endprocedure'||cmd==='endfunction')return{kind:'end',keyword:cmd==='endprocedure'?'end procedure':'end function',content:tail,beforeDedent:true,end:true,numberable:true};
    return{kind:'state',content:s,numberable:true};
  }

  function readClientGroup(text,start){
    let i=start||0;while(i<text.length&&/\s/.test(text[i]))i++;if(text[i]!=='{')return null;let depth=1,escaped=false;
    for(let j=i+1;j<text.length;j++){const ch=text[j];if(escaped){escaped=false;continue;}if(ch==='\\'){escaped=true;continue;}if(ch==='{')depth++;else if(ch==='}'){depth--;if(depth===0)return{value:text.slice(i+1,j),start:i,end:j+1};}}return null;
  }

  function latexRichDom(text){
    const src=String(text||'');const out=[];let buf='',i=0;const flush=()=>{if(buf){out.push(buf);buf='';}};
    while(i<src.length){
      if(src.startsWith('\\(',i)){const e=src.indexOf('\\)',i+2);if(e>=0){flush();out.push(mathDom(normalizeAlgorithmMath(src.slice(i+2,e))));i=e+2;continue;}}
      if(src[i]==='$'&&src[i-1]!=='\\'){let e=i+1;while((e=src.indexOf('$',e))>=0&&src[e-1]==='\\')e++;if(e>=0){flush();out.push(mathDom(normalizeAlgorithmMath(src.slice(i+1,e))));i=e+1;continue;}}
      if(src[i]==='\\'){
        const cm=/^\\([A-Za-z@]+|.)/.exec(src.slice(i));if(cm){const name=cm[1];let p=i+cm[0].length;
          if(['textsc','textbf','emph','textit','texttt'].includes(name)){const g=readClientGroup(src,p);if(g){flush();const tag=name==='textbf'?'strong':(name==='emph'||name==='textit')?'em':name==='texttt'?'code':'span';const attrs=name==='textsc'?{class:'latex-smallcaps'}:{};out.push([tag,attrs,...latexRichDom(g.value)]);i=g.end;continue;}}
          if(name.toLowerCase()==='call'){const g1=readClientGroup(src,p);if(g1){const rest=src.slice(g1.end);const g2=readClientGroup(rest,0);flush();out.push(['span',{class:'latex-smallcaps'},g1.value]);if(g2){out.push('(');out.push(...latexRichDom(g2.value));out.push(')');i=g1.end+g2.end;continue;}}}
          if(name.toLowerCase()==='return'){flush();out.push(['span',{class:'pm-algorithm-keyword'},'return']);i=p;continue;}
          if(name.toLowerCase()==='comment'){const g=readClientGroup(src,p);if(g){flush();out.push(['span',{class:'pm-algorithm-comment'},'// ',...latexRichDom(g.value)]);i=g.end;continue;}}
          if(name.length===1&&'%_$&#{}'.includes(name)){buf+=name;i=p;continue;}
        }
      }
      if(src[i]==='~'){buf+='\u00a0';i++;continue;}buf+=src[i++];
    }flush();return out;
  }
  function normalizeAlgorithmMath(input){
    const src=String(input||'');let out='',i=0;
    while(i<src.length){
      if(src.startsWith('\\Call',i)){
        const name=readClientGroup(src,i+5);
        const args=name?readClientGroup(src,name.end):null;
        if(name&&args){
          const op=String(name.value||'').replace(/\\textsc\s*\{([^{}]*)\}/g,'$1');
          out+=`\\operatorname{${op}}\\!\\left(${args.value}\\right)`;
          i=args.end;continue;
        }
      }
      out+=src[i++];
    }
    return out;
  }

  function mathDom(latex){return ['span',{class:'pm-inline-math math-render',contenteditable:'false','data-latex':latex},`\\(${latex}\\)`];}

  function algorithmMetadataFromLatex(raw){
    const read=name=>{const re=new RegExp('\\\\'+name+'\\s*\\{','m');const m=re.exec(raw||'');if(!m)return'';const brace=String(raw).indexOf('{',m.index);const g=readClientGroup(String(raw),brace);return g?.value||'';};
    return{caption:read('caption'),label:read('label')};
  }

  function stripMathLabels(s){return String(s||'').replace(/\\label\s*\{[^{}]*\}/g,'');}
  function mathPreviewBody(s){return stripMathLabels(s).split(/\r?\n/).filter(line=>line.trim()!=='').join('\n');}
  function mathPreviewSource(a){const clean=symbols.mathSource(mathPreviewBody(a.latex||''));return a.env?`\\begin{${a.env}}\n${clean}\n\\end{${a.env}}`:`\\[${clean}\\]`;}

  function renderApp(restore){
    if (!model || !PM) return;
    const app=$('#app'); if(view){view.destroy();view=null;} app.innerHTML='';
    app.appendChild(buildDocumentBar());
    app.appendChild(buildToolbar());
    const shell=el('div','shell');
    shell.appendChild(buildLeft());
    shell.appendChild(buildSplitter('left'));
    shell.appendChild(buildCenter(restore));
    shell.appendChild(buildSplitter('right'));
    shell.appendChild(buildRight());
    if(commentDraft || rightTab === 'todos')shell.classList.add('sidebar-open');
    app.appendChild(shell);
    app.appendChild(buildSelectionPopover());
    applyPaneLayout(shell);
    requestAnimationFrame(()=>{
      restoreViewport(restore);
      scheduleSelectionPopover();
      requestAnimationFrame(()=>{setupMathObserver(document);scheduleDirtyMath(document,0);});
    });
  }

  function clampPane(value,min,max){return Math.max(min,Math.min(max,Number(value)||min));}
  function fitPaneWidths(shell,preserve){
    if(!shell||shell.clientWidth<=820)return;
    let left=clampPane(paneWidths.left,PANE_LIMITS.leftMin,PANE_LIMITS.leftMax);
    let right=clampPane(paneWidths.right,PANE_LIMITS.rightMin,PANE_LIMITS.rightMax);
    const sideBudget=Math.max(PANE_LIMITS.leftMin+PANE_LIMITS.rightMin,shell.clientWidth-PANE_LIMITS.centerMin-PANE_LIMITS.splitters);
    if(left+right>sideBudget){
      if(preserve==='left'){
        right=Math.max(PANE_LIMITS.rightMin,sideBudget-left);
        left=Math.max(PANE_LIMITS.leftMin,sideBudget-right);
      }else if(preserve==='right'){
        left=Math.max(PANE_LIMITS.leftMin,sideBudget-right);
        right=Math.max(PANE_LIMITS.rightMin,sideBudget-left);
      }else{
        let excess=left+right-sideBudget;
        const leftRoom=left-PANE_LIMITS.leftMin,rightRoom=right-PANE_LIMITS.rightMin,totalRoom=leftRoom+rightRoom;
        if(totalRoom>0){const leftCut=Math.min(leftRoom,excess*(leftRoom/totalRoom));left-=leftCut;excess-=leftCut;right-=Math.min(rightRoom,excess);}
      }
    }
    paneWidths={left:Math.round(left),right:Math.round(right)};
  }
  function applyPaneLayout(shell,preserve){
    if(!shell)return;
    fitPaneWidths(shell,preserve);
    shell.style.setProperty('--left-pane-width',`${paneWidths.left}px`);
    shell.style.setProperty('--right-pane-width',`${paneWidths.right}px`);
    shell.querySelector('.splitter-left')?.setAttribute('aria-valuenow',String(paneWidths.left));
    shell.querySelector('.splitter-right')?.setAttribute('aria-valuenow',String(paneWidths.right));
  }
  function persistPaneWidths(){
    const previous=vscode.getState?.()||{};
    vscode.setState?.({...previous,paneWidths:{...paneWidths}});
  }
  function normalizePaperFontId(value){return paperFontIds.has(String(value||''))?String(value):'georgia';}
  function normalizePaperFontSize(value){const raw=String(value??'').trim();const size=Math.round(Number(raw));return raw&&Number.isFinite(size)?Math.max(10,Math.min(32,size)):16;}
  function normalizePaperWidth(value){const raw=String(value??'').trim();const width=Math.round(Number(raw));return raw&&Number.isFinite(width)?Math.max(560,Math.min(1600,width)):820;}
  function currentPaperFont(){return PAPER_FONT_PRESETS.find(x=>x.id===paperFontId)||PAPER_FONT_PRESETS[0];}
  function applyPaperAppearance(){
    document.documentElement?.style?.setProperty?.('--paper-font-family',currentPaperFont().css);
    document.documentElement?.style?.setProperty?.('--paper-font-size',`${paperFontSize}px`);
    document.documentElement?.style?.setProperty?.('--paper-width',`${paperWidth}px`);
    const select=document.getElementById?.('paper-font-select');if(select)select.value=paperFontId;
    const size=document.getElementById?.('paper-font-size');if(size)size.value=String(paperFontSize);
    const width=document.getElementById?.('paper-width');if(width)width.value=String(paperWidth);
  }
  function persistPaperAppearanceState(){const previous=vscode.getState?.()||{};vscode.setState?.({...previous,paperFontId,paperFontSize,paperWidth});}
  function setPaperFont(value){paperFontId=normalizePaperFontId(value);applyPaperAppearance();persistPaperAppearanceState();send({type:'setEditorFont',value:paperFontId});}
  function previewPaperFontSize(value){const raw=String(value??'').trim();const size=Math.round(Number(raw));if(!raw||!Number.isFinite(size)||size<10||size>32)return;paperFontSize=size;applyPaperAppearance();}
  function setPaperFontSize(value){paperFontSize=normalizePaperFontSize(value);applyPaperAppearance();persistPaperAppearanceState();send({type:'setEditorFontSize',value:paperFontSize});}
  function previewPaperWidth(value){const raw=String(value??'').trim();const width=Math.round(Number(raw));if(!raw||!Number.isFinite(width)||width<560||width>1600)return;paperWidth=width;applyPaperAppearance();}
  function setPaperWidth(value){paperWidth=normalizePaperWidth(value);applyPaperAppearance();persistPaperAppearanceState();send({type:'setEditorWidth',value:paperWidth});}
  function paperFontControl(){
    const select=document.createElement('select');select.id='paper-font-select';select.className='paper-font-select';select.title='Font used only on the paper editor surface';select.setAttribute('aria-label','Paper editor font');
    for(const preset of PAPER_FONT_PRESETS){const option=document.createElement('option');option.value=preset.id;option.textContent=preset.label;select.appendChild(option);}
    select.value=paperFontId;select.addEventListener('change',()=>setPaperFont(select.value));
    const wrap=el('label','property paper-font-property');wrap.appendChild(h('span','property-label','Paper font'));wrap.appendChild(select);return wrap;
  }
  function paperFontSizeControl(){
    const input=document.createElement('input');input.id='paper-font-size';input.type='number';input.min='10';input.max='32';input.step='1';input.value=String(paperFontSize);input.title='Base text size used only on the paper editor surface';input.setAttribute('aria-label','Paper editor font size in pixels');input.addEventListener('input',()=>previewPaperFontSize(input.value));input.addEventListener('change',()=>setPaperFontSize(input.value));
    const wrap=el('label','property paper-font-size-property');wrap.appendChild(h('span','property-label','Paper font size (px)'));wrap.appendChild(input);return wrap;
  }
  function paperWidthControl(){
    const input=document.createElement('input');input.id='paper-width';input.type='number';input.min='560';input.max='1600';input.step='20';input.value=String(paperWidth);input.title='Maximum width of the white paper editor surface';input.setAttribute('aria-label','Paper editor width in pixels');input.addEventListener('input',()=>previewPaperWidth(input.value));input.addEventListener('change',()=>setPaperWidth(input.value));
    const wrap=el('label','property paper-width-property');wrap.appendChild(h('span','property-label','Paper width (px)'));wrap.appendChild(input);return wrap;
  }
  function buildSplitter(side){
    const splitter=el('div',`splitter splitter-${side}`);
    splitter.tabIndex=0;
    splitter.setAttribute('role','separator');
    splitter.setAttribute('aria-orientation','vertical');
    splitter.setAttribute('aria-label',side==='left'?'Resize document and files pane':'Resize properties and comments pane');
    splitter.setAttribute('aria-valuemin',String(side==='left'?PANE_LIMITS.leftMin:PANE_LIMITS.rightMin));
    splitter.setAttribute('aria-valuemax',String(side==='left'?PANE_LIMITS.leftMax:PANE_LIMITS.rightMax));
    splitter.title='Drag to resize; use arrow keys for precise adjustment';
    splitter.addEventListener('pointerdown',event=>startPaneResize(event,side,splitter));
    splitter.addEventListener('keydown',event=>resizePaneWithKeyboard(event,side));
    return splitter;
  }
  function startPaneResize(event,side,splitter){
    if(event.button!==0)return;
    const shell=splitter.closest('.shell');if(!shell||shell.clientWidth<=820)return;
    event.preventDefault();
    applyPaneLayout(shell,side);
    const startX=event.clientX,startWidth=paneWidths[side];
    splitter.setPointerCapture?.(event.pointerId);
    splitter.classList.add('active');document.body.classList.add('resizing-panes');
    const move=next=>{
      const delta=next.clientX-startX;
      if(side==='left'){
        const max=Math.min(PANE_LIMITS.leftMax,shell.clientWidth-PANE_LIMITS.splitters-PANE_LIMITS.centerMin-paneWidths.right);
        paneWidths.left=clampPane(startWidth+delta,PANE_LIMITS.leftMin,Math.max(PANE_LIMITS.leftMin,max));
      }else{
        const max=Math.min(PANE_LIMITS.rightMax,shell.clientWidth-PANE_LIMITS.splitters-PANE_LIMITS.centerMin-paneWidths.left);
        paneWidths.right=clampPane(startWidth-delta,PANE_LIMITS.rightMin,Math.max(PANE_LIMITS.rightMin,max));
      }
      applyPaneLayout(shell,side);
    };
    const finish=()=>{
      splitter.classList.remove('active');document.body.classList.remove('resizing-panes');
      splitter.removeEventListener('pointermove',move);splitter.removeEventListener('pointerup',finish);splitter.removeEventListener('pointercancel',finish);
      persistPaneWidths();
    };
    splitter.addEventListener('pointermove',move);splitter.addEventListener('pointerup',finish);splitter.addEventListener('pointercancel',finish);
  }
  function resizePaneWithKeyboard(event,side){
    if(event.key!=='ArrowLeft'&&event.key!=='ArrowRight')return;
    const shell=event.currentTarget.closest('.shell');if(!shell||shell.clientWidth<=820)return;
    event.preventDefault();
    const step=event.shiftKey?40:10;
    const direction=event.key==='ArrowRight'?1:-1;
    paneWidths[side]+=side==='left'?direction*step:-direction*step;
    applyPaneLayout(shell,side);persistPaneWidths();
  }


  function buildDocumentBar() {
    const bar = el('header', 'document-bar');
    const identity = el('div', 'document-identity');
    identity.appendChild(h('span', 'document-icon', 'TₑX'));
    const names = el('div', 'document-names');
    names.appendChild(h('div', 'document-name', model.editingFileRelative || 'Untitled paper'));
    names.appendChild(h('div', 'document-subtitle', 'LaTeX Paper Designer'));
    identity.appendChild(names);
    bar.appendChild(identity);
    const status = button('Saved', 'Save paper now', flushDocumentSave, 'save-pill');
    status.id = 'status';
    status.setAttribute('aria-live', 'polite');
    bar.appendChild(status);
    const actions = el('div', 'document-actions');
    actions.appendChild(
      button('Source', 'Open LaTeX source', () => {
        sendAfterEdits({
          type: 'openSource',
          uid: selectedUid || model.editingFileBlocks?.[0]?.uid,
          fileRelative: model.editingFileRelative,
        });
      }),
    );
    actions.appendChild(
      button('Refresh', 'Reload project', () => {
        sendAfterEdits({ type: 'refresh' });
      }),
    );
    actions.appendChild(button('Open PDF', 'Open compiled PDF', () => send({ type: 'openPdf' })));
    actions.appendChild(
      button(
        'Build PDF',
        'Compile paper',
        () => {
          sendAfterEdits({ type: 'render' });
        },
        'primary',
      ),
    );
    bar.appendChild(actions);
    return bar;
  }
  function buildToolbar() {
    const t = el('div', 'toolbar');
    t.setAttribute('aria-label', 'Paper editing tools');
    t.appendChild(
      menuButton('Insert ▾', [
        ['Paragraph', () => addBlock('paragraph')],
        ['Chapter', () => addBlock('section', 0)],
        ['Section', () => addBlock('section', 1)],
        ['Subsection', () => addBlock('section', 2)],
        ['Subsubsection', () => addBlock('section', 3)],
        ['Quote', () => addBlock('quote')],
        ['Definition', () => addBlock('definition')],
        ['Theorem', () => addBlock('theorem')],
        ['Lemma', () => addBlock('lemma')],
        ['Example', () => addBlock('example')],
        ['Remark', () => addBlock('remark')],
        ['Proof', () => addBlock('proof')],
        ['Display equation', insertDisplayMath],
        ['Table', () => addBlock('table')],
        ['Figure', chooseFigure],
        ['Draw.io diagram', createDrawio],
        ['Raw LaTeX block', () => addBlock('raw')],
      ]),
    );
    t.appendChild(sep());
    t.appendChild(
      button(
        'B',
        'Bold',
        () => run(PM['prosemirror-commands'].toggleMark(schema.marks.strong)),
        'bold',
      ),
    );
    t.appendChild(
      button(
        'I',
        'Italic',
        () => run(PM['prosemirror-commands'].toggleMark(schema.marks.emphasis)),
        'italic',
      ),
    );
    t.appendChild(
      button(
        'U',
        'Underline',
        () => run(PM['prosemirror-commands'].toggleMark(schema.marks.underline)),
        'underline',
      ),
    );
    t.appendChild(
      menuButton('Format ▾', [
        ['Small caps', () => run(PM['prosemirror-commands'].toggleMark(schema.marks.smallcaps))],
        [
          'Bullet list',
          () => run(PM['prosemirror-schema-list'].wrapInList(schema.nodes.bullet_list)),
        ],
        [
          'Numbered list',
          () => run(PM['prosemirror-schema-list'].wrapInList(schema.nodes.ordered_list)),
        ],
        ['Inline LaTeX', insertRawInline],
      ]),
    );
    t.appendChild(sep());
    t.appendChild(button('∑ Equation', 'Insert equation (Cmd/Ctrl+E)', insertInlineMath));
    t.appendChild(button('References', 'Search bibliography (Cmd/Ctrl+Shift+C)', insertCitation));
    t.appendChild(button('§ Link', 'Insert cross reference', insertReference));
    t.appendChild(button('Comment', 'Comment on selected text (Cmd/Ctrl+Alt+M)', addComment));
    const spellButton = button('ABC✓', 'Toggle local spell checking', toggleSpellCheck);
    spellButton.id = 'spell-check-toggle';
    spellButton.classList.toggle('active', spellCheckEnabled);
    t.appendChild(spellButton);
    const page = button(
      'Page settings',
      'Paper font and width',
      () => switchRightTab('page'),
      'toolbar-page',
    );
    t.appendChild(page);
    return t;
  }

  function buildLeft(){
    const left=el('aside','left');left.appendChild(h('div','panel-title','DOCUMENT'));
    const out=el('div','outline');
    const baseLevel = model.blocks?.some(b => b.level === 0) ? 0 : 1;
    for(const b of model.blocks||[]) addOutline(b,out,baseLevel);
    left.appendChild(out);
    left.appendChild(h('div','panel-title','FILES'));
    const files = el('div', 'file-list');
    for (const file of model.files || []) {
      const row = button(file.relative, file.relative, () => sendAfterEdits({ type: 'loadFile', fileRelative: file.relative }), 'file-row');
      if (file.relative === model.editingFileRelative) row.classList.add('active');
      files.appendChild(row);
    }
    left.appendChild(files);
    return left;
  }
  function addOutline(b,parent,baseLevel){
    // The document tree is deliberately a true outline: only sectioning
    // commands through subsubsection. Other semantic objects stay in the paper.
    if(b.type!=='section'||Number(b.level)>3)return;
    const title=inlinePlain(b.title)||humanEnv(b.command||'section');
    const depth=Math.max(0,Number(b.level??1)-baseLevel);
    const row = button(title, title, () => {
      if (b.fileRelative === model.editingFileRelative) return selectUid(b.uid);
      pendingUid = b.uid;
      sendAfterEdits({ type: 'loadFile', fileRelative: b.fileRelative });
    }, 'outline-row');
    row.style.paddingLeft=`${8+depth*14}px`;parent.appendChild(row);
  }

  function editorAttributes(){return{'data-vscode-context':JSON.stringify({webviewSection:'paper'}),spellcheck:'false',autocorrect:'off',autocapitalize:'sentences',lang:'en-US'};}
  function toggleSpellCheck(){
    spellCheckEnabled=!spellCheckEnabled;
    const b=document.getElementById('spell-check-toggle');if(b)b.classList.toggle('active',spellCheckEnabled);
    refreshSpellDecorations();
    setStatus(spellCheckEnabled?(spellDictionaryReady?'Spell check on':'Loading spell dictionary…'):'Spell check off');
  }

  function buildCenter(restore){
    const c=el('main','center');
    c.addEventListener('scroll',scheduleSelectionPopover,{passive:true});
    const paper=el('div','paper');
    if(model.editingFileRelative===model.rootRelative){const head=el('div','paper-header');head.appendChild(editableMeta('title',model.metadata?.title||'','paper-title'));head.appendChild(editableMeta('author',model.metadata?.author||'','paper-author'));paper.appendChild(head);}
    const host=el('div','pm-host');host.id='pm-editor';paper.appendChild(host);c.appendChild(paper);
    const plugins=makePlugins();
    const pmDoc=astBlocksToPm(model.editingFileBlocks||[]);
    const {EditorState}=PM['prosemirror-state']; const {EditorView}=PM['prosemirror-view'];
    const state=EditorState.create({doc:pmDoc,schema,plugins});
    editGeneration=0;lastSyncedGeneration=0;
    view=new EditorView(host,{state,
      attributes:editorAttributes(),
      nodeViews:{inline_math:createInlineMathNodeView,figure:createFigureNodeView},
      dispatchTransaction(tr){
        const ns=view.state.apply(tr);
        if(tr.docChanged)mapCommentAnchors(tr,ns);
        view.updateState(ns);updateSelection();
        if(tr.docChanged){
          editGeneration++;setStatus('Modified');
          clearTimeout(saveTimer);saveTimer=setTimeout(syncDocument,900);
          scheduleDirtyMath(host,180);
        }
      },
      handleDOMEvents:{
        mousedown(editorView,event){
          const comment=event.target?.closest?.('[data-comment-id]');
          if(comment){event.preventDefault();focusCommentById(comment.dataset.commentId);return true;}
          // The theorem heading is display chrome, not editable content.  Treat a
          // click there as an explicit selection of the containing environment,
          // while clicks in the theorem body continue to behave like normal text
          // editing.  Doing this on mousedown prevents the browser from placing a
          // nearby caret before ProseMirror can create the NodeSelection.
          const title=event.target?.closest?.('.pm-theorem-title');
          if(!title||!editorView.dom.contains(title))return false;
          const wrapper=title.closest('.pm-theorem[data-uid]');
          const uid=wrapper?.getAttribute?.('data-uid')||'';
          const hit=uid?findPmNodeByUidInDoc(editorView.state.doc,uid):null;
          if(!hit||hit.node.type!==schema.nodes.theorem)return false;
          const {NodeSelection}=PM['prosemirror-state'];
          event.preventDefault();event.stopPropagation();
          editorView.dispatch(editorView.state.tr.setSelection(NodeSelection.create(editorView.state.doc,hit.pos)).scrollIntoView());
          editorView.focus();
          return true;
        },
        contextmenu(editorView,event){
          // The native VS Code context menu sends the command asynchronously.
          // Remember the click itself, independent of the text selection.
          const hit = editorView.posAtCoords({left:event.clientX, top:event.clientY});
          contextPosition = hit?.pos ?? editorView.state.selection.head;
          const target=event.target?.closest?.('.pm-spelling-error');
          if(!target)return false;
          event.preventDefault();event.stopPropagation();openSpellingMenu(target);return true;
        }
      },
      handleTextInput(_v,from,to,text){
        if(text==='/'&&from===to&&view.state.selection.$from.parent.type===schema.nodes.paragraph&&view.state.selection.$from.parent.content.size===0){
          openBlockCommandMenu();
          return true;
        }
        if(from!==to||!view.state.selection.$from.parent.inlineContent)return false;
        const prev=from>0?view.state.doc.textBetween(from-1,from,'',''):'';
        const prevPrev=from>1?view.state.doc.textBetween(from-2,from-1,'',''):'';
        if(text==='$'&&prev!=='\\'){openMathFromTypedDelimiter(from,'$');return true;}
        if(!['(','['].includes(text)||prev!=='\\'||prevPrev==='\\')return false;
        openMathFromTypedDelimiter(from-1,'\\'+text);return true;
      },
      handlePaste(_v,event,_slice){return handleSemanticPaste(event);},
      clipboardTextSerializer(slice){return clipboardLatexText(slice);},
      handleClickOn(_v,_pos,node,nodePos,event){
        if(node.type?.name==='include'){
          event?.preventDefault?.();event?.stopPropagation?.();
          if(!node.attrs.resolvedPath)return showNotice('Included file',`Cannot resolve \\${node.attrs.command||'input'}{${node.attrs.target||''}}.`),true;
          sendAfterEdits({type:'openInclude',uid:node.attrs.uid});
          return true;
        }
        if(node.type?.name==='todo'){
          event.preventDefault();
          editTodo(nodePos,node);
          return true;
        }
        if(!['inline_math','display_math','citation'].includes(node.type?.name))return false;
        const {NodeSelection}=PM['prosemirror-state'];
        const current=view.state.selection;
        if(!(current instanceof NodeSelection)||current.from!==nodePos){
          view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc,nodePos)));
          updateSelection();
        }
        editNodeAt(node,nodePos);
        return true;
      },
      handleDoubleClickOn(_v,_pos,node,nodePos,event){
        if(!['inline_math','todo'].includes(node.type?.name)&&!isEditableAtom(node))return false;
        event?.preventDefault?.();event?.stopPropagation?.();
        const {NodeSelection}=PM['prosemirror-state'];
        view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc,nodePos)));
        updateSelection();
        editNodeAt(node,nodePos);
        return true;
      }
    });
    view.dom.addEventListener('blur',scheduleSelectionPopover);view.dom.addEventListener('focus',scheduleSelectionPopover);
    view.dom.addEventListener('drop',handleDrop,true);view.dom.addEventListener('dragover',e=>{if(e.dataTransfer?.files?.length)e.preventDefault();},true);
    requestAnimationFrame(()=>{
      if(pendingTodoIndex !== null){
        selectTodo(pendingTodoIndex);
        pendingTodoIndex = null;
      } else if(pendingUid){selectUid(pendingUid);pendingUid=null;}
      else if(!restoreSelection(restore)) updateSelection();
    });
    return c;
  }

  function captureViewState(){
    const center=document.querySelector('.center');
    if(!view||!model)return center?{fileRelative:model?.editingFileRelative||'',scrollTop:center.scrollTop,scrollLeft:center.scrollLeft}:null;
    const sel=view.state.selection;
    const uid=uidAtSelection();
    const hit=uid?findPmNodeByUid(uid):null;
    let cursorTop=null;
    try{cursorTop=view.coordsAtPos(sel.head).top;}catch(_){/* atomic nodes can lack text coords */}
    return{
      fileRelative:model.editingFileRelative,
      uid,
      nodeSelection:Boolean(sel.node),
      from:sel.from,to:sel.to,
      relFrom:hit?sel.from-(hit.pos+1):null,
      relTo:hit?sel.to-(hit.pos+1):null,
      hadFocus:view.hasFocus(),
      scrollTop:center?.scrollTop||0,scrollLeft:center?.scrollLeft||0,
      cursorTop
    };
  }

  function captureDeleteViewState(operation){
    const saved=captureViewState()||{fileRelative:model?.editingFileRelative||'',scrollTop:0,scrollLeft:0,from:0,to:0,hadFocus:false};
    if(operation?.fileRelative&&operation.fileRelative!==saved.fileRelative)return saved;
    const anchor=Math.max(0,Number(saved.from||0));
    const relative=operation?.selectEdge==='end'?Number.MAX_SAFE_INTEGER:0;
    return{...saved,uid:String(operation?.selectUid||'')||null,nodeSelection:false,relFrom:relative,relTo:relative,from:anchor,to:anchor,cursorTop:null,preserveAbsoluteScroll:true};
  }

  function restoreSelection(saved){
    if(!saved||!view||saved.fileRelative!==model.editingFileRelative)return false;
    const {NodeSelection,TextSelection}=PM['prosemirror-state'];
    try{
      let sel=null;
      if(saved.uid){
        const hit=findPmNodeByUid(saved.uid);
        if(hit){
          if(saved.nodeSelection||hit.node.isAtom||!hit.node.isTextblock)sel=NodeSelection.create(view.state.doc,hit.pos);
          else{
            const start=hit.pos+1,end=start+hit.node.content.size;
            const from=Math.max(start,Math.min(end,start+(saved.relFrom??0)));
            const to=Math.max(start,Math.min(end,start+(saved.relTo??saved.relFrom??0)));
            sel=TextSelection.create(view.state.doc,from,to);
          }
        }
      }
      if(!sel){
        const max=view.state.doc.content.size;
        const from=Math.max(0,Math.min(max,saved.from||0));
        const to=Math.max(0,Math.min(max,saved.to??from));
        sel=TextSelection.create(view.state.doc,from,to);
      }
      view.dispatch(view.state.tr.setSelection(sel));
      updateSelection();
      if(saved.hadFocus)view.focus();
      return true;
    }catch(_){return false;}
  }

  function restoreViewport(saved){
    if(!saved||!view||saved.fileRelative!==model.editingFileRelative)return;
    requestAnimationFrame(()=>{
      const center=document.querySelector('.center');if(!center)return;
      center.scrollLeft=saved.scrollLeft||0;
      if(saved.preserveAbsoluteScroll){center.scrollTop=saved.scrollTop||0;return;}
      if(saved.cursorTop!=null){
        try{const now=view.coordsAtPos(view.state.selection.head).top;center.scrollTop+=(now-saved.cursorTop);return;}catch(_){/* use absolute scroll fallback */}
      }
      center.scrollTop=saved.scrollTop||0;
    });
  }

  function deleteSelectedSourcePreservingBlock(state){
    const node=state?.selection?.node;
    const kind=node?.type?.name||'';
    if(!['algorithm','table','raw_block'].includes(kind))return false;
    const uid=String(node?.attrs?.uid||'');
    if(!uid)return false;
    const label=kind==='algorithm'?'algorithm':kind==='table'?'table':'raw LaTeX block';
    // Route explicit keyboard deletion through the same trusted command used by
    // Properties -> Delete Object.  Generic ProseMirror synchronization remains
    // fail-closed and is never allowed to silently drop source-preserving nodes.
    openConfirmModal('Delete object',`Delete this ${label}?`,()=>sendAfterEdits({type:'deleteBlock',uid}));
    return true;
  }

  function makePlugins(){
    const {keymap}=PM['prosemirror-keymap']; const cmd=PM['prosemirror-commands']; const hist=PM['prosemirror-history']; const list=PM['prosemirror-schema-list'];
    const keys={
      'Mod-b':cmd.toggleMark(schema.marks.strong),'Mod-i':cmd.toggleMark(schema.marks.emphasis),'Mod-z':hist.undo,'Shift-Mod-z':hist.redo,'Mod-y':hist.redo,
      'Mod-s':()=>{flushDocumentSave();return true;},
      'Mod-Shift-m':()=>{insertInlineMath();return true;},
      'Mod-e':()=>{const sel=view.state.selection;if(sel.node?.type.name.includes('math'))editNodeAt(sel.node,sel.from);else insertInlineMath();return true;},
      'Mod-Shift-c':()=>{insertCitation();return true;},
      'Mod-Alt-m':()=>{addComment();return true;},
      'Mod-Shift-l':()=>{insertRawInline();return true;},
      'Backspace':state=>deleteSelectedSourcePreservingBlock(state),
      'Delete':state=>deleteSelectedSourcePreservingBlock(state),
      'Tab':list.sinkListItem(schema.nodes.list_item),'Shift-Tab':list.liftListItem(schema.nodes.list_item),
      'Enter':(state,dispatch,editorView)=>{
        const sel=state.selection;
        if(['inline_math','todo'].includes(sel.node?.type?.name)){editNodeAt(sel.node,sel.from);return true;}
        return cmd.chainCommands(list.splitListItem(schema.nodes.list_item),cmd.newlineInCode,cmd.createParagraphNear,cmd.liftEmptyBlock,cmd.splitBlock)(state,dispatch,editorView);
      }
    };
    return [hist.history(),blockIdPlugin(),selectionHighlightPlugin(),spellCheckPlugin(),keymap(keys),keymap(cmd.baseKeymap)];
  }

  function blockIdPlugin() {
    const { Plugin } = PM['prosemirror-state'];
    return new Plugin({
      appendTransaction(transactions, _oldState, state) {
        if (!transactions.some(tr => tr.docChanged)) return null;
        // Splitting a paragraph can copy its ID to both halves. Give new
        // blocks an identity in the live document, before the host sees them.
        const seen = new Set();
        let fix = null;
        state.doc.descendants((node, pos) => {
          const { uid } = node.attrs;
          if (uid !== undefined) {
            if (!uid || seen.has(uid)) {
              fix ??= state.tr;
              fix.setNodeAttribute(pos, 'uid', clientUid(node.type.name));
            } else {
              seen.add(uid);
            }
          }
          return !node.isTextblock;
        });
        return fix;
      },
    });
  }

  function selectionHighlightPlugin(){
    // Never mutate ProseMirror-owned DOM directly to indicate the current
    // paragraph/object or comment anchor.  Decorations are ProseMirror's
    // transaction-aware way to style selections without triggering DOM
    // reparsing (which is especially important for MathJax-backed NodeViews).
    const {Plugin}=PM['prosemirror-state'];
    const {Decoration,DecorationSet}=PM['prosemirror-view'];
    return new Plugin({
      props:{
        decorations(state){
          const decorations=[];
          const sel=state.selection;
          let node=null,pos=null;
          if(sel.node?.attrs?.uid){node=sel.node;pos=sel.from;}
          else{
            const $p=sel.$from;
            for(let d=$p.depth;d>0;d--){
              const n=$p.node(d);
              if(n.attrs?.uid){node=n;pos=$p.before(d);break;}
            }
          }
          if(node&&pos!=null&&node.isBlock)decorations.push(Decoration.node(pos,pos+node.nodeSize,{class:'pm-selected'}));
          for(const t of model?.comments||[]){
            if(t.resolved||t.fileRelative!==model?.editingFileRelative)continue;
            const r=commentRangeForThread(t,state);if(!r||r.to<=r.from)continue;
            const cls=t.id===activeCommentId?'pm-comment-anchor pm-comment-anchor-active':'pm-comment-anchor';
            decorations.push(Decoration.inline(r.from,r.to,{class:cls,'data-comment-id':t.id}));
          }
          return decorations.length?DecorationSet.create(state.doc,decorations):DecorationSet.empty;
        }
      }
    });
  }


  function spellCheckPlugin(){
    const {Plugin,PluginKey}=PM['prosemirror-state'];
    const {DecorationSet}=PM['prosemirror-view'];
    const key=new PluginKey('paper-designer-spellcheck');
    return new Plugin({
      key,
      state:{
        init(_config,state){return buildSpellDecorations(state.doc);},
        apply(tr,old,_oldState,newState){
          if(tr.docChanged||tr.getMeta('spellRefresh'))return buildSpellDecorations(newState.doc);
          return old?.map?.(tr.mapping,tr.doc)||DecorationSet.empty;
        }
      },
      props:{decorations(state){return key.getState(state);}}
    });
  }

  function buildSpellDecorations(doc){
    const {Decoration,DecorationSet}=PM['prosemirror-view'];
    if(!spellCheckEnabled||!spellDictionaryReady||!spellDictionary)return DecorationSet.empty;
    const out=[];
    doc.descendants((node,pos)=>{
      if(!node.isText||!node.text)return;
      if(node.marks?.some(m=>m.type===schema.marks.code))return;
      const text=node.text;
      const re=/[A-Za-zÀ-ÖØ-öø-ÿ]+(?:['’][A-Za-zÀ-ÖØ-öø-ÿ]+)*/g;
      let m;
      while((m=re.exec(text))){
        const raw=m[0];const word=normalizeSpellToken(raw);
        if(!word||shouldIgnoreSpellWord(raw,word)||isCorrectSpellWord(word))continue;
        const from=pos+m.index,to=from+raw.length;
        out.push(Decoration.inline(from,to,{class:'pm-spelling-error','data-spell-word':raw,'data-spell-from':String(from),'data-spell-to':String(to),title:`Possible misspelling: ${raw}. Right-click for suggestions.`}));
      }
    });
    return out.length?DecorationSet.create(doc,out):DecorationSet.empty;
  }

  function normalizeSpellToken(value){return String(value||'').replace(/[’]/g,"'").toLowerCase();}
  function shouldIgnoreSpellWord(raw,word){
    if(!word||word.length<2)return true;
    if(spellIgnored.has(word))return true;
    if(projectSpellWords.has(word))return true;
    if(/^[A-Z]{2,}$/.test(raw))return true;
    if(/[A-Z].*[A-Z]/.test(raw.slice(1)))return true;
    return false;
  }
  function isCorrectSpellWord(word){
    if(projectSpellWords.has(word)||spellIgnored.has(word))return true;
    if(spellDictionary?.has(word))return true;
    // Handle a few productive apostrophe forms conservatively.
    if(word.endsWith("'s")&&spellDictionary?.has(word.slice(0,-2)))return true;
    if(word.endsWith("s'")&&spellDictionary?.has(word.slice(0,-1)))return true;
    return false;
  }
  function applyProjectSpellWords(m){
    projectSpellWords.clear();
    for(const w of m?.spellWords||[]){const n=normalizeSpellToken(w);if(n)projectSpellWords.add(n);}
    if(view&&spellDictionaryReady)refreshSpellDecorations();
  }
  async function loadSpellDictionary(){
    if(spellLoadPromise)return spellLoadPromise;
    const url=window.PaperDesignerSpellWordsUrl;
    if(!url){setStatus('Spell dictionary unavailable');return null;}
    spellLoadPromise=(async()=>{
      try{
        const response=await fetch(url);if(!response.ok)throw new Error(`HTTP ${response.status}`);
        const text=await response.text();
        spellDictionary=new Set(text.split(/\r?\n/).map(x=>x.trim()).filter(Boolean));
        spellDictionaryReady=true;spellIndex=null;
        refreshSpellDecorations();
        setStatus(spellCheckEnabled?'Spell check ready':'Spell check off');
        return spellDictionary;
      }catch(error){
        spellDictionaryReady=false;console.warn('Spell dictionary',error);setStatus('Spell dictionary failed to load');return null;
      }
    })();
    return spellLoadPromise;
  }
  function refreshSpellDecorations(){
    if(!view)return;
    view.dispatch(view.state.tr.setMeta('spellRefresh',true));
  }
  function makeSpellIndex(){
    if(spellIndex||!spellDictionary)return spellIndex;
    spellIndex=new Map();
    for(const w of spellDictionary){
      if(w.length<2||w.length>28)continue;
      const first=w[0];let byLen=spellIndex.get(first);if(!byLen){byLen=new Map();spellIndex.set(first,byLen);}
      let arr=byLen.get(w.length);if(!arr){arr=[];byLen.set(w.length,arr);}arr.push(w);
    }
    return spellIndex;
  }
  function spellingSuggestions(word,limit=6){
    const w=normalizeSpellToken(word);const idx=makeSpellIndex();if(!idx||!w)return[];
    const first=w[0],byLen=idx.get(first);if(!byLen)return[];
    const scored=[];
    for(let len=Math.max(2,w.length-2);len<=w.length+2;len++)for(const cand of byLen.get(len)||[]){
      const d=editDistanceLimited(w,cand,2);if(d<=2)scored.push([d,Math.abs(cand.length-w.length),cand]);
    }
    scored.sort((a,b)=>a[0]-b[0]||a[1]-b[1]||a[2].localeCompare(b[2]));
    return [...new Set(scored.slice(0,limit*3).map(x=>x[2]))].slice(0,limit);
  }
  function editDistanceLimited(a,b,max){
    if(Math.abs(a.length-b.length)>max)return max+1;
    let prev=Array.from({length:b.length+1},(_,i)=>i),cur=new Array(b.length+1);
    for(let i=1;i<=a.length;i++){
      cur[0]=i;let rowMin=cur[0];
      for(let j=1;j<=b.length;j++){cur[j]=Math.min(prev[j]+1,cur[j-1]+1,prev[j-1]+(a[i-1]===b[j-1]?0:1));rowMin=Math.min(rowMin,cur[j]);}
      if(rowMin>max)return max+1;[prev,cur]=[cur,prev];
    }
    return prev[b.length];
  }
  function openSpellingMenu(target){
    const word=String(target?.dataset?.spellWord||'');const from=Number(target?.dataset?.spellFrom),to=Number(target?.dataset?.spellTo);
    if(!word||!Number.isFinite(from)||!Number.isFinite(to))return;
    const suggestions=spellingSuggestions(word);
    closeModal();modal=el('div','modal-backdrop');const box=el('div','modal spell-menu');box.appendChild(h('h3','',word));
    if(suggestions.length){box.appendChild(h('div','spell-suggestion-title','Suggestions'));for(const suggestion of suggestions){const row=button(suggestion,`Replace with ${suggestion}`,()=>{closeModal();replaceSpelling(from,to,suggestion);},'spell-suggestion');box.appendChild(row);}}
    else box.appendChild(h('p','muted','No close suggestions found.'));
    const a=el('div','modal-actions');
    a.appendChild(button('Add TODO','Add TODO at this word',()=>{
      closeModal();
      editTodo(contextPosition ?? from);
      contextPosition = null;
    }));
    a.appendChild(button('Ignore this session','Ignore',()=>{spellIgnored.add(normalizeSpellToken(word));closeModal();refreshSpellDecorations();}));
    a.appendChild(button('Add to project dictionary','Add to dictionary',()=>{const n=normalizeSpellToken(word);projectSpellWords.add(n);send({type:'spellAddWord',word:n});closeModal();refreshSpellDecorations();},'primary'));
    a.appendChild(button('Cancel','Cancel',closeModal));box.appendChild(a);modal.appendChild(box);document.body.appendChild(modal);
  }
  function replaceSpelling(from,to,replacement){
    if(!view)return;const max=view.state.doc.content.size;if(from<0||to>max||to<=from)return;
    view.dispatch(view.state.tr.insertText(replacement,from,to));view.focus();
  }

  function astBlocksToPm(blocks){return schema.nodes.doc.create(null,(blocks||[]).map(astBlockToPm).filter(Boolean));}
  function astBlockToPm(b){
    const a={uid:b.uid||'',fileRelative:b.fileRelative||model.editingFileRelative||''};
    switch(b.type){
      case 'paragraph':return schema.nodes.paragraph.create(a,astInlineToPm(b.inlines));
      case 'section':return schema.nodes.heading.create({...a,level:b.level??1,shortTitle:b.shortTitle??null,command:b.command||'section',label:b.label||''},astInlineToPm(b.title));
      case 'environment':return schema.nodes.theorem.create({...a,env:b.env||'theorem',optional:b.optional||'',label:b.label||'',theoremLike:b.theoremLike!==false},(b.blocks||[]).map(astBlockToPm).filter(Boolean));
      case 'list':{const t=b.ordered?schema.nodes.ordered_list:schema.nodes.bullet_list;const items=(b.items||[]).map(it=>schema.nodes.list_item.create(null,ensureListItemBlocks(it.blocks)));return t.create({...a,optional:b.optional||'',order:1},items);}
      case 'math':return schema.nodes.display_math.create({...a,latex:b.latex||'',env:b.env||'',delimiter:b.delimiter||'bracket',label:b.label||'',labelInBody:Boolean(b.labelInBody)});
      case 'algorithm':return schema.nodes.algorithm.create({...a,env:b.env||'algorithm',optional:b.optional||'',caption:b.caption||'',label:b.label||'',latex:b.latex||'',displayText:b.displayText||''});
      case 'table':return schema.nodes.table.create({...a,env:b.env||'table',placement:b.placement||'',caption:b.caption||'',label:b.label||'',latex:b.latex||'',tabularEnv:b.tabularEnv||'',columnSpec:b.columnSpec||''});
      case 'figure':return schema.nodes.figure.create({...a,env:b.env||'figure',placement:b.placement||'t',path:b.path||'',options:b.options||'',label:b.label||'',previewUri:b.previewUri||'',drawio:!!b.drawio},astInlineToPm(b.caption));
      case 'include':return schema.nodes.include.create({...a,command:b.command||'input',target:b.target||'',resolvedPath:b.resolvedPath||''});
      case 'raw':return schema.nodes.raw_block.create({...a,latex:b.latex||''});
      default:return schema.nodes.raw_block.create({...a,latex:b.latex||''});
    }
  }
  function ensureListItemBlocks(blocks){let xs=(blocks||[]).map(astBlockToPm).filter(Boolean);if(!xs.length||xs[0].type!==schema.nodes.paragraph)xs.unshift(schema.nodes.paragraph.create(null));return xs;}
  function astInlineToPm(nodes,marks=[]){const out=[];for(const n of nodes||[]){if(n.type==='text'){if(n.text)out.push(schema.text(n.text,marks));continue;}if(n.type==='mark'){const mt=markTypeFor(n.mark);const m=mt?.create({command:n.mark||defaultMarkCommand(mt)});out.push(...astInlineToPm(n.children,m?[...marks,m]:marks));continue;}if(n.type==='math')out.push(schema.nodes.inline_math.create({latex:n.latex||'',delimiter:n.delimiter||'paren'},null,marks));else if(n.type==='reference')out.push(schema.nodes.reference.create({command:n.command||'ref',target:n.target||''},null,marks));else if(n.type==='citation')out.push(schema.nodes.citation.create({command:n.command||'cite',target:n.target||''},null,marks));else if(n.type==='label')out.push(schema.nodes.label.create({value:n.value||''},null,marks));else if(n.type==='todo')out.push(schema.nodes.todo.create({body:n.body,options:n.options},null,marks));else if(n.type==='raw')out.push(schema.nodes.raw_inline.create({latex:n.latex||''},null,marks));else if(n.type==='hard_break')out.push(schema.nodes.hard_break.create(null,null,marks));}return out;}
  function markTypeFor(cmd){if(cmd==='textbf'||cmd==='bfseries')return schema.marks.strong;if(cmd==='emph'||cmd==='textit'||cmd==='itshape')return schema.marks.emphasis;if(cmd==='underline')return schema.marks.underline;if(cmd==='textsc')return schema.marks.smallcaps;if(cmd==='texttt')return schema.marks.code;return schema.marks.emphasis;}
  function defaultMarkCommand(t){return t===schema.marks.strong?'textbf':t===schema.marks.code?'texttt':t===schema.marks.underline?'underline':t===schema.marks.smallcaps?'textsc':'emph';}

  function pmToAstBlocks(doc){const out=[];doc.forEach(n=>{const b=pmBlockToAst(n);if(b)out.push(b);});return out;}
  function pmBlockToAst(n){const a=n.attrs||{}, common={uid:a.uid||clientUid(n.type.name),fileRelative:a.fileRelative||model.editingFileRelative};
    switch(n.type.name){
      case 'paragraph':return{type:'paragraph',inlines:pmInlineToAst(n),...common};
      case 'heading':return{type:'section',level:a.level,shortTitle:a.shortTitle,command:a.command||commandForLevel(a.level),title:pmInlineToAst(n),label:a.label||'',...common};
      case 'theorem':return{type:'environment',env:a.env,optional:a.optional||'',label:a.label||'',theoremLike:a.theoremLike!==false,blocks:pmChildrenBlocks(n),...common};
      case 'bullet_list':case 'ordered_list':{const items=[];n.forEach(it=>items.push({blocks:pmChildrenBlocks(it)}));return{type:'list',ordered:n.type.name==='ordered_list',env:n.type.name==='ordered_list'?'enumerate':'itemize',optional:a.optional||'',items,...common};}
      case 'display_math':return{type:'math',display:true,env:a.env||undefined,delimiter:a.delimiter||'bracket',latex:a.latex||'',label:a.label||'',labelInBody:Boolean(a.labelInBody),...common};
      case 'algorithm':return{type:'algorithm',env:a.env||'algorithm',optional:a.optional||'',caption:a.caption||'',label:a.label||'',latex:a.latex||'',displayText:a.displayText||'',...common};
      case 'table':return{type:'table',env:a.env||'table',placement:a.placement||'',caption:a.caption||'',label:a.label||'',latex:a.latex||'',tabularEnv:a.tabularEnv||'',columnSpec:a.columnSpec||'',...common};
      case 'figure':return{type:'figure',env:a.env||'figure',placement:a.placement||'t',path:a.path||'',options:a.options||'',caption:pmInlineToAst(n),label:a.label||'',...common};
      case 'include':return{type:'include',command:a.command||'input',target:a.target||'',resolvedPath:a.resolvedPath||null,...common};
      case 'raw_block':return{type:'raw',latex:a.latex||'',display:'raw',...common};
      default:return null;
    }}
  function pmChildrenBlocks(node){const out=[];node.forEach(n=>{const b=pmBlockToAst(n);if(b)out.push(b);});return out;}
  function pmInlineToAst(node){const out=[];node.forEach(n=>{let atom;if(n.isText)atom={type:'text',text:n.text||''};else if(n.type.name==='inline_math')atom={type:'math',latex:n.attrs.latex||'',delimiter:n.attrs.delimiter||'paren'};else if(n.type.name==='reference')atom={type:'reference',command:n.attrs.command||'ref',target:n.attrs.target||''};else if(n.type.name==='citation')atom={type:'citation',command:n.attrs.command||'cite',target:n.attrs.target||''};else if(n.type.name==='label')atom={type:'label',value:n.attrs.value||''};else if(n.type.name==='todo')atom={type:'todo',body:n.attrs.body,options:n.attrs.options};else if(n.type.name==='raw_inline')atom={type:'raw',latex:n.attrs.latex||''};else if(n.type.name==='hard_break')atom={type:'hard_break'};if(!atom)return;for(let i=n.marks.length-1;i>=0;i--){const m=n.marks[i];atom={type:'mark',mark:m.attrs.command||defaultMarkCommand(m.type),children:[atom]};}out.push(atom);});return mergeTextAst(out);}

  function syncDocument(){
    if(!view||!model||editGeneration===lastSyncedGeneration)return false;
    const generation=editGeneration;
    const blocks=pmToAstBlocks(view.state.doc);
    send({type:'replaceFileBlocks',fileRelative:model.editingFileRelative,blocks,generation});
    lastSyncedGeneration=generation;setStatus('Saving…');return true;
  }
  function flushDocumentSave() {
    clearTimeout(saveTimer);
    saveTimer = null;
    syncDocument();
  }

  // The host processes messages in order. Commands that read or replace the
  // model need the live edits first, even during the 900 ms autosave delay.
  function sendAfterEdits(message) {
    flushDocumentSave();
    send(message);
  }

  function run(command){if(!view)return;view.focus();command(view.state,view.dispatch,view);}

  function updateSelection(){if(!view)return;updateTodos?.(view.state);scheduleSelectionPopover();lastSelection={from:view.state.selection.from,to:view.state.selection.to};const uid=uidAtSelection();const nodeType=view.state.selection.node?.type?.name||'';if(uid!==selectedUid||nodeType!==selectedNodeType){selectedUid=uid;selectedNodeType=nodeType;renderInspectorOnly();}}
  function uidAtSelection(){const sel=view.state.selection;if(sel.node?.attrs?.uid)return sel.node.attrs.uid;const $p=sel.$from;for(let d=$p.depth;d>0;d--){const n=$p.node(d);if(n.attrs?.uid)return n.attrs.uid;}return null;}
  function findPmNodeByUidInDoc(doc,uid){let found=null;doc?.descendants((n,pos)=>{if(n.attrs?.uid===uid){found={node:n,pos};return false;}return true;});return found;}
  function findPmNodeByUid(uid){return findPmNodeByUidInDoc(view?.state.doc,uid);}
  function pmPositionAtTextOffset(doc,from,to,target){
    target=Math.max(0,Number(target||0));if(target<=0)return from;
    const total=doc.textBetween(from,to,' ','').length;if(target>=total)return to;
    let lo=from,hi=to;
    while(lo<hi){const mid=Math.floor((lo+hi)/2);const n=doc.textBetween(from,mid,' ','').length;if(n<target)lo=mid+1;else hi=mid;}
    return lo;
  }
  function commentRangeForThread(t,state=view?.state){
    if(!t||!state||t.fileRelative!==model?.editingFileRelative)return null;
    const f=findPmNodeByUidInDoc(state.doc,t.blockUid);if(!f)return null;
    const from=f.pos+1,to=Math.max(from,f.pos+f.node.nodeSize-1);
    const text=state.doc.textBetween(from,to,' ','');
    let start=Math.max(0,Math.min(text.length,Number(t.start||0))),end=Math.max(start,Math.min(text.length,Number(t.end||start)));
    if(t.quote&&text.slice(start,end)!==t.quote){const at=text.indexOf(t.quote);if(at>=0){start=at;end=at+t.quote.length;}}
    const a=pmPositionAtTextOffset(state.doc,from,to,start),b=pmPositionAtTextOffset(state.doc,from,to,end);
    return{from:a,to:Math.max(a,b)};
  }
  function refreshCommentHighlight(){if(view)view.dispatch(view.state.tr.setMeta('paperDesignerCommentHighlight',activeCommentId||''));}
  function jumpToTodo(entry) {
    if (entry.file === model.editingFileRelative) return selectTodo(entry.index);
    pendingTodoIndex = entry.index;
    sendAfterEdits({ type:'loadFile', fileRelative:entry.file });
  }

  function selectTodo(index) {
    const { NodeSelection } = PM['prosemirror-state'];
    let target;
    view.state.doc.descendants((node, pos) => {
      if (node.type === schema.nodes.todo && index-- === 0) target = pos;
    });
    if (target == null) return;
    view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, target)).scrollIntoView());
    view.focus();
  }

  function editTodo(pos, original = null) {
    if (modal || !view) return;
    const editor = view;
    const doc = view.state.doc;
    const box = el('div', 'modal compact-editor-modal todo-dialog');
    box.appendChild(h('h3', '', original ? 'Edit TODO' : 'Add TODO'));
    const input = document.createElement('textarea');
    const body = original?.attrs.body || '';
    const raw = escapeText(todoText(body)) !== body;
    input.value = todoText(body);
    input.placeholder = 'What needs to be done?';
    input.setAttribute('aria-label', 'TODO text');
    if (raw) box.appendChild(h('p', 'muted', 'This TODO contains LaTeX. Edit its source below.'));
    box.appendChild(input);

    const apply = remove => {
      closeModal();
      if (view !== editor || view.state.doc !== doc) {
        showNotice('Paper changed', 'Reopen the TODO at the desired position.');
        return;
      }
      // Each dialog action must be independently undoable, even in quick succession.
      const tr = PM['prosemirror-history'].closeHistory(view.state.tr);
      if (remove) {
        tr.delete(pos, pos + original.nodeSize);
      } else {
        const text = raw ? input.value : escapeText(input.value.trim().replace(/\s*\n\s*/g, ' '));
        const note = schema.nodes.todo.create({ ...original?.attrs, body:text }, null, original?.marks);
        if (original) tr.replaceWith(pos, pos + original.nodeSize, note);
        else if (doc.resolve(pos).parent.inlineContent) tr.insert(pos, note);
        else {
          // A click between blocks has no inline parent yet.
          tr.insert(pos, schema.nodes.paragraph.create(null, note));
          pos++;
        }
        // Resume writing after the note so typing cannot overwrite it.
        tr.setSelection(PM['prosemirror-state'].TextSelection.create(tr.doc, pos + note.nodeSize));
      }
      view.dispatch(tr.scrollIntoView());
      view.dispatch(PM['prosemirror-history'].closeHistory(view.state.tr));
      if (rightTab !== 'todos') switchRightTab('todos');
      view.focus();
    };
    const actions = el('div', 'modal-actions');
    if (original) actions.appendChild(button('Delete TODO', 'Delete TODO', () => apply(true), 'danger'));
    const save = button(original ? 'Save' : 'Add TODO', 'Save TODO', () => apply(false), 'primary');
    const validate = () => { save.disabled = !input.value.trim(); };
    validate();
    input.oninput = validate;
    input.onkeydown = e => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); save.click(); }
    };
    actions.append(button('Cancel', 'Cancel', cancelModal), save);
    box.appendChild(actions);
    mountModal(box);
    input.focus();
  }

  function focusCommentById(id){
    const t=(model?.comments||[]).find(x=>x.id===id);if(!t)return;
    activeCommentId=id;rightTab='comments';document.querySelector('.shell')?.classList.add('sidebar-open');
    if(t.fileRelative!==model.editingFileRelative){pendingCommentId=id;renderRightOnly();sendAfterEdits({ type: 'loadFile', fileRelative: t.fileRelative });return;}
    const r=commentRangeForThread(t);if(!r){refreshCommentHighlight();renderRightOnly();return;}
    const {TextSelection}=PM['prosemirror-state'];
    try{view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc,r.from,r.to)).setMeta('paperDesignerCommentHighlight',id).scrollIntoView());view.focus();}
    catch(_){refreshCommentHighlight();}
    renderRightOnly();
  }
  function selectUid(uid){if(!view)return;const f=findPmNodeByUid(uid);if(!f)return;const {NodeSelection,TextSelection}=PM['prosemirror-state'];let sel;try{sel=f.node.isAtom||!f.node.isTextblock?NodeSelection.create(view.state.doc,f.pos):TextSelection.create(view.state.doc,f.pos+1);}catch(_){return;}view.dispatch(view.state.tr.setSelection(sel).scrollIntoView());view.focus();}


  function buildRight() {
    updateTodos = null;
    const r = el('aside', 'right');
    r.setAttribute('aria-label', 'Paper sidebar');
    const tabs = el('div', 'sidebar-tabs');
    tabs.setAttribute('role', 'tablist');
    for (const [id, label] of [
      ['comments', 'Comments'],
      ['todos', 'TODOs'],
      ['object', 'Object'],
      ['page', 'Page'],
    ]) {
      const count = (model.comments || []).filter((t) => !t.resolved).length;
      const tab = button(label + (id === 'comments' && count ? ` ${count}` : ''), label, () =>
        switchRightTab(id),
      );
      tab.setAttribute('role', 'tab');
      tab.setAttribute('aria-selected', String(rightTab === id));
      tabs.appendChild(tab);
    }
    const dismiss = button(
      '×',
      'Close sidebar',
      () => document.querySelector('.shell')?.classList.remove('sidebar-open'),
      'sidebar-dismiss',
    );
    tabs.appendChild(dismiss);
    r.appendChild(tabs);
    const content = el('div', 'sidebar-content');
    content.setAttribute('role', 'tabpanel');
    r.appendChild(content);
    if (rightTab === 'todos') {
      updateTodos = createTodoSidebar(content, {
        model, collapsed:collapsedTodos, jump:jumpToTodo,
        add:()=>editTodo(view.state.selection.head),
      });
      updateTodos(view.state);
    } else if (rightTab === 'page') {
      content.appendChild(h('h3', 'sidebar-title', 'Page settings'));
      content.appendChild(h('p', 'muted', 'Adjust your writing canvas.'));
      const settings = el('div', 'editor-settings');
      settings.appendChild(paperFontControl());
      settings.appendChild(paperFontSizeControl());
      settings.appendChild(paperWidthControl());
      content.appendChild(settings);
    } else if (rightTab === 'object') {
      content.appendChild(h('h3', 'sidebar-title', 'Object properties'));
      const properties = el('div', 'properties');
      renderProperties(properties);
      content.appendChild(properties);
    } else {
      const tools = el('div', 'comment-tools');
      tools.appendChild(button('+ Comment', 'Comment on selected text', addComment, 'primary'));
      const toggle = el('label', 'resolved-toggle'),
        check = document.createElement('input');
      check.type = 'checkbox';
      check.checked = showResolved;
      check.onchange = () => {
        showResolved = check.checked;
        renderRightOnly();
      };
      toggle.append(check, document.createTextNode('Resolved'));
      tools.appendChild(toggle);
      content.appendChild(tools);
      const comments = el('div', 'comments');
      renderComments(comments);
      content.appendChild(comments);
    }
    return r;
  }
  function switchRightTab(tab) {
    rightTab = tab;
    renderRightOnly();
    document.querySelector('.shell')?.classList.add('sidebar-open');
  }
  function renderInspectorOnly() {
    if (rightTab !== 'object') return;
    const properties = document.querySelector('.right .properties');
    if (properties) {
      properties.replaceChildren();
      renderProperties(properties);
    }
  }

  function renderRightOnly(){const old=document.querySelector('.right');if(old)old.replaceWith(buildRight());}
  function renderProperties(p){
    const atom=view?.state.selection?.node;
    if(atom?.type.name==='todo'){
      p.appendChild(h('div','property-type','TODO'));
      p.appendChild(button('Edit TODO','Edit TODO',()=>editTodo(view.state.selection.from,atom)));
      return;
    }
    if(atom&&isEditableAtom(atom)){
      const label=atom.type.name==='inline_math'?'Inline mathematics':atom.type.name==='display_math'?'Display mathematics':atom.type.name==='algorithm'?'Algorithm':atom.type.name==='table'?'Table':atom.type.name==='raw_inline'?'Raw inline LaTeX':atom.type.name==='raw_block'?'Raw LaTeX':atom.type.name==='reference'?'Reference':'Citation';
      p.appendChild(h('div','property-type',label));
      p.appendChild(button(atom.type.name.includes('math')?'Edit TeX':'Edit','Edit selected object',()=>editSelectedAtomOrBlock()));
    }
    const selected = selectedUid && findPmNodeByUid(selectedUid);
    const hit = selected && pmBlockToAst(selected.node);
    if(!hit){if(!atom)p.appendChild(h('div','muted','Select an object or text.'));return;}
    const b=hit;if(!atom||!isEditableAtom(atom))p.appendChild(h('div','property-type',prettyType(b)));
    if(['section','environment','math','figure'].includes(b.type))p.appendChild(propertyInput('Label',b.label||'',v=>sendAfterEdits({type:'updateString',uid:b.uid,field:'label',value:v})));
    if(b.type==='section'){
      p.appendChild(propertySelect('Heading type',String(b.level??1),[
        ['0','Chapter'],['1','Section'],['2','Subsection'],['3','Subsubsection'],['4','Paragraph'],['5','Subparagraph']
      ],v=>changeHeadingType(b.uid,Number(v))));
    }
    if(b.type==='environment'){
      const defs=[...(model?.theoremDefinitions||[]),{env:'quote'},{env:'quotation'}];
      if(!defs.some(d=>d.env===b.env))defs.push({env:b.env,displayName:theoremDisplayName(b.env)});
      const seen=new Set();
      const envOptions=defs.filter(d=>d?.env&&!seen.has(d.env)&&seen.add(d.env)).map(d=>[d.env,d.displayName||humanEnv(d.env)]);
      envOptions.push(['__custom__','Custom…']);
      p.appendChild(propertySelect('Environment type',b.env||'theorem',envOptions,v=>{
        if(v==='__custom__')openTextModal('Environment type',b.env||'',x=>{const next=String(x||'').trim();if(next)changeTheoremType(b.uid,next);},{saveLabel:'Apply',compact:true});
        else changeTheoremType(b.uid,v);
      },{allowCustom:true}));
      if(!isQuote(b.env))p.appendChild(propertyInput('Name / optional title',b.optional||'',v=>sendAfterEdits({type:'updateString',uid:b.uid,field:'optional',value:v})));
    }
    if(b.type==='figure' && selected.node.attrs.drawio)
      p.appendChild(button('Edit in Draw.io','Open the editable diagram beside the paper',()=>sendAfterEdits({type:'openDrawio',uid:b.uid})));
    if(b.type==='figure'){p.appendChild(propertyInput('File',b.path||'',v=>sendAfterEdits({type:'updateString',uid:b.uid,field:'path',value:v})));p.appendChild(propertyInput('Options',b.options||'',v=>sendAfterEdits({type:'updateString',uid:b.uid,field:'options',value:v})));p.appendChild(propertyInput('Placement',b.placement||'',v=>sendAfterEdits({type:'updateString',uid:b.uid,field:'placement',value:v})));}
    if(b.type==='math'&&!atom)p.appendChild(button('Edit TeX','Edit formula source',()=>editSelectedAtomOrBlock()));
    if(b.type==='algorithm')p.appendChild(button('Edit algorithm LaTeX','Edit algorithm source',()=>editSelectedAtomOrBlock()));
    if(b.type==='table')p.appendChild(button('Edit table LaTeX','Edit table source',()=>editSelectedAtomOrBlock()));
    if(b.type==='raw')p.appendChild(button('Edit raw LaTeX','Edit raw source',()=>editSelectedAtomOrBlock()));
    p.appendChild(button('Open Source','Open source location',()=>sendAfterEdits({type:'openSource',uid:b.uid})));
    p.appendChild(button('Delete Object','Delete selected object',()=>openConfirmModal('Delete object',`Delete this ${prettyType(b)}?`,()=>sendAfterEdits({type:'deleteBlock',uid:b.uid})),'danger'));
  }


  function renderComments(container) {
    if (commentDraft) {
      const draft = el('div', 'comment-card active comment-composer');
      draft.appendChild(h('div', 'comment-quote', commentDraft.anchor.quote));
      draft.appendChild(h('div', 'comment-card-label', 'New comment'));
      const input = document.createElement('textarea');
      input.placeholder = 'Write a comment…';
      input.setAttribute('aria-label', 'New comment');
      input.value = commentDraft.text;
      input.oninput = () => {
        commentDraft.text = input.value;
        submit.disabled = !input.value.trim();
      };
      const actions = el('div', 'comment-actions');
      const submit = button(
        'Comment',
        'Post comment',
        () => {
          const text = input.value.trim();
          if (!text || !commentDraft) return;
          const anchor = commentDraft.anchor;
          commentDraft = null;
          sendAfterEdits({ type: 'commentAdd', anchor, text });
          renderRightOnly();
        },
        'primary',
      );
      submit.disabled = !input.value.trim();
      actions.append(
        submit,
        button('Cancel', 'Cancel comment', () => {
          commentDraft = null;
          renderRightOnly();
          view.focus();
        }),
      );
      input.onkeydown = (event) => {
        if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
          event.preventDefault();
          submit.click();
        }
      };
      draft.append(input, actions);
      container.appendChild(draft);
    }
    const threads = (model.comments || []).filter((t) => showResolved || !t.resolved);
    if (!threads.length && !commentDraft) {
      const empty = el('div', 'comments-empty');
      empty.appendChild(h('div', 'empty-symbol', '“ ”'));
      empty.appendChild(h('h3', '', 'A place for the conversation'));
      empty.appendChild(h('p', '', 'Select text in your paper to leave a comment.'));
      container.appendChild(empty);
    }
    for (const thread of threads) {
      const card = el(
        'article',
        `comment-card${thread.id === activeCommentId ? ' active' : ''}${thread.resolved ? ' resolved' : ''}`,
      );
      card.dataset.threadId = thread.id;
      const quote = button(
        thread.quote || prettyType({ type: thread.blockType || 'comment' }),
        'Jump to commented text',
        () => focusCommentById(thread.id),
        'comment-quote',
      );
      card.appendChild(quote);
      const meta = el('div', 'comment-meta');
      meta.appendChild(h('span', 'comment-card-label', thread.resolved ? 'Resolved' : 'Comment'));
      const date = thread.messages?.[0]?.createdAt;
      if (date) {
        const parsed = new Date(date);
        if (!Number.isNaN(parsed.getTime()))
          meta.appendChild(
            h(
              'time',
              'comment-time',
              parsed.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }),
            ),
          );
      }
      card.appendChild(meta);
      for (const [index, message] of (thread.messages || []).entries()) {
        const entry = el('div', index ? 'comment-reply' : 'comment-message');
        if (index) entry.appendChild(h('span', 'comment-card-label', 'Reply'));
        entry.appendChild(h('div', 'comment-text', message.text));
        card.appendChild(entry);
      }
      const actions = el('div', 'comment-actions');
      actions.appendChild(
        button('Reply', 'Reply in thread', () => {
          activeCommentId = thread.id;
          renderRightOnly();
          document.querySelector(`[data-reply-for="${cssEsc(thread.id)}"]`)?.focus();
        }),
      );
      actions.appendChild(
        button(thread.resolved ? 'Reopen' : '✓ Resolve', 'Toggle resolved', () => {
          sendAfterEdits({ type: 'commentResolve', id: thread.id, resolved: !thread.resolved });
        }),
      );
      actions.appendChild(
        button(
          'Delete',
          'Delete thread',
          () =>
            openConfirmModal('Delete comment', 'Delete this comment thread?', () =>
              sendAfterEdits({ type: 'commentDelete', id: thread.id }),
            ),
          'danger-link',
        ),
      );
      card.appendChild(actions);
      if (thread.id === activeCommentId && !thread.resolved) {
        const input = document.createElement('textarea');
        input.className = 'reply-input';
        input.dataset.replyFor = thread.id;
        input.placeholder = 'Reply to this thread…';
        input.setAttribute('aria-label', 'Reply to comment');
        input.value = replyDrafts.get(thread.id) || '';
        input.oninput = () => {
          replyDrafts.set(thread.id, input.value);
          reply.disabled = !input.value.trim();
        };
        const reply = button(
          'Reply',
          'Post reply',
          () => {
            const text = input.value.trim();
            if (!text) return;
            replyDrafts.delete(thread.id);
            sendAfterEdits({ type: 'commentReply', id: thread.id, text });
          },
          'primary',
        );
        reply.disabled = !input.value.trim();
        input.onkeydown = (event) => {
          if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
            event.preventDefault();
            reply.click();
          }
        };
        card.append(input, reply);
      }
      container.appendChild(card);
    }
  }
  function buildSelectionPopover() {
    const popover = el('div', 'selection-popover');
    popover.hidden = true;
    popover.setAttribute('role', 'toolbar');
    popover.setAttribute('aria-label', 'Selected text actions');
    popover.append(
      button(
        'B',
        'Bold',
        () => run(PM['prosemirror-commands'].toggleMark(schema.marks.strong)),
        'bold',
      ),
      button(
        'I',
        'Italic',
        () => run(PM['prosemirror-commands'].toggleMark(schema.marks.emphasis)),
        'italic',
      ),
      button('+ Comment', 'Comment on selection', addComment),
    );
    return popover;
  }
  function scheduleSelectionPopover() {
    if (selectionFrame) return;
    selectionFrame = requestAnimationFrame(() => {
      selectionFrame = null;
      const popover = document.querySelector('.selection-popover');
      if (!popover || !view) return;
      const selection = view.state.selection;
      popover.hidden = Boolean(
        modal ||
          selection.empty ||
          !view.hasFocus() ||
          selection.$from.parent !== selection.$to.parent ||
          !selection.$from.parent.inlineContent,
      );
      if (popover.hidden) return;
      const start = view.coordsAtPos(selection.from),
        end = view.coordsAtPos(selection.to),
        center = document.querySelector('.center').getBoundingClientRect();
      if (start.bottom < center.top || start.top > center.bottom) {
        popover.hidden = true;
        return;
      }
      popover.style.left = `${Math.max(12, Math.min(window.innerWidth - popover.offsetWidth - 12, (start.left + end.right - popover.offsetWidth) / 2))}px`;
      popover.style.top = `${Math.max(center.top + 6, start.top - 44)}px`;
    });
  }
  function mapCommentAnchors(tr, nextState) {
    const anchors = [
      ...(model.comments || []).filter((t) => t.fileRelative === model.editingFileRelative),
      ...(commentDraft ? [commentDraft.anchor] : []),
    ];
    for (const anchor of anchors) {
      const range = commentRangeForThread(anchor, view.state);
      if (!range) continue;
      const hit = findPmNodeByUidInDoc(nextState.doc, anchor.blockUid);
      if (!hit) continue;
      const start = hit.pos + 1,
        end = start + hit.node.content.size;
      const from = Math.max(start, Math.min(end, tr.mapping.map(range.from, 1)));
      const to = Math.max(from, Math.min(end, tr.mapping.map(range.to, -1)));
      anchor.start = nextState.doc.textBetween(start, from, ' ', '').length;
      anchor.quote = nextState.doc.textBetween(from, to, ' ', '');
      anchor.end = anchor.start + anchor.quote.length;
    }
  }

  function openMathFromTypedDelimiter(position, delimiter) {
    const inline = delimiter !== '\\[';
    const type = inline ? schema.nodes.inline_math : schema.nodes.display_math;
    const attrs = inline
      ? { latex: '', delimiter: delimiter === '$' ? 'dollar' : 'paren' }
      : { latex: '', delimiter: 'bracket' };
    const end = position + (delimiter === '$' ? 0 : 1);
    openEquationEditor(type.create(attrs), null, {
      onApply: (nextAttrs) => {
        const node = type.create(
          inline
            ? nextAttrs
            : { ...nextAttrs, uid: clientUid('math'), fileRelative: model.editingFileRelative },
        );
        view.dispatch(view.state.tr.replaceRangeWith(position, end, node).scrollIntoView());
      },
      onCancel: () => {
        view.dispatch(view.state.tr.insertText(delimiter === '$' ? '$' : delimiter.slice(1), end));
      },
    });
  }

  function handleSemanticPaste(event){
    if(!view||!event?.clipboardData)return false;
    const html=event.clipboardData.getData('text/html')||'';
    // ProseMirror's DOM parser can reconstruct our semantic inline nodes when
    // the rich clipboard payload still contains Paper Designer data attributes.
    if(/data-pd-node=["'](?:inline-math|reference|citation|raw-inline|label|todo)["']/.test(html))return false;
    const text=event.clipboardData.getData('text/plain')||'';
    if(!text||!containsInlineMathSyntax(text))return false;
    const sel=view.state.selection;
    if(sel.node||!sel.$from.parent.inlineContent||sel.$from.parent!==sel.$to.parent)return false;
    if(/[\r\n]/.test(text))return false; // let ProseMirror preserve paragraph structure for multiline clipboard data
    const nodes=parseClipboardInlineMath(text);
    if(!nodes.some(n=>n.type===schema.nodes.inline_math))return false;
    const {Fragment,Slice}=PM['prosemirror-model'];
    view.dispatch(view.state.tr.replaceSelection(new Slice(Fragment.fromArray(nodes),0,0)).scrollIntoView());
    view.focus();return true;
  }

  function containsInlineMathSyntax(text){return /\\\([\s\S]*?\\\)/.test(text)||/(^|[^\\])\$[^$\n]+\$/.test(text);}
  function parseClipboardInlineMath(text){
    const out=[];let buf='';let i=0;
    const flush=()=>{if(buf){out.push(schema.text(buf));buf='';}};
    while(i<text.length){
      if(text.startsWith('\\(',i)){
        const end=text.indexOf('\\)',i+2);
        if(end>=0){flush();out.push(schema.nodes.inline_math.create({latex:text.slice(i+2,end),delimiter:'paren'}));i=end+2;continue;}
      }
      if(text[i]==='$'&&(i===0||text[i-1]!=='\\')&&text[i+1]!=='$'){
        let end=i+1;while(end<text.length){if(text[end]==='$'&&text[end-1]!=='\\'&&text[end+1]!=='$')break;end++;}
        if(end<text.length){flush();out.push(schema.nodes.inline_math.create({latex:text.slice(i+1,end),delimiter:'dollar'}));i=end+1;continue;}
      }
      buf+=text[i++];
    }
    flush();return out;
  }

  function clipboardLatexText(slice){return clipboardFragmentLatex(slice?.content).replace(/\n{3,}/g,'\n\n');}
  function clipboardFragmentLatex(fragment){
    let out='';let first=true;
    fragment?.forEach?.(node=>{
      if(!first&&node.isBlock)out+='\n\n';
      out+=clipboardNodeLatex(node);first=false;
    });
    return out;
  }
  function clipboardNodeLatex(node){
    if(node.isText){let text=node.text||'';for(let i=node.marks.length-1;i>=0;i--){const cmd=node.marks[i].attrs.command||defaultMarkCommand(node.marks[i].type);text=`\\${cmd}{${text}}`;}return text;}
    switch(node.type?.name){
      case 'inline_math':return node.attrs.delimiter==='dollar'?`$${node.attrs.latex||''}$`:`\\(${node.attrs.latex||''}\\)`;
      case 'reference':return `\\${node.attrs.command||'ref'}{${node.attrs.target||''}}`;
      case 'citation':return `\\${node.attrs.command||'cite'}{${node.attrs.target||''}}`;
      case 'label':return `\\label{${node.attrs.value||''}}`;
      case 'todo':return todoLatex(node.attrs);
      case 'raw_inline':case 'raw_block':return node.attrs.latex||'';
      case 'hard_break':return '\n';
      case 'display_math':return node.attrs.env?`\\begin{${node.attrs.env}}\n${node.attrs.latex||''}\n\\end{${node.attrs.env}}`:`\\[\n${node.attrs.latex||''}\n\\]`;
      case 'algorithm':return node.attrs.latex||'';
      case 'table':return node.attrs.latex||'';
      case 'include':return `\\${node.attrs.command||'input'}{${node.attrs.target||''}}`;
      default:return clipboardFragmentLatex(node.content);
    }
  }


  function insertInlineMath() {
    if (!view) return;
    const selection = view.state.selection;
    if (['inline_math', 'display_math'].includes(selection.node?.type.name)) {
      return openEquationEditor(selection.node, selection.from);
    }
    if (
      selection.node ||
      !selection.$from.parent.inlineContent ||
      selection.$from.parent !== selection.$to.parent
    )
      return showNotice('Insert equation', 'Place the cursor or select text within one paragraph.');
    const from = selection.from,
      to = selection.to;
    const latex = selection.empty ? '' : view.state.doc.textBetween(from, to, ' ', '');
    openEquationEditor(schema.nodes.inline_math.create({ latex, delimiter: 'paren' }), null, {
      allowModeChange: true,
      onApply: (attrs, inline) => {
        const node = inline
          ? schema.nodes.inline_math.create(attrs)
          : schema.nodes.display_math.create({
              ...attrs,
              uid: clientUid('math'),
              fileRelative: model.editingFileRelative,
            });
        view.dispatch(view.state.tr.replaceRangeWith(from, to, node).scrollIntoView());
      },
    });
  }
  function insertDisplayMath() {
    if (!view) return;
    const selection = view.state.selection;
    const from = selection.from,
      to = selection.to;
    openEquationEditor(schema.nodes.display_math.create({ latex: '', env: 'equation*' }), null, {
      onApply: (attrs) => {
        view.dispatch(
          view.state.tr
            .replaceRangeWith(
              from,
              to,
              schema.nodes.display_math.create({
                ...attrs,
                uid: clientUid('math'),
                fileRelative: model.editingFileRelative,
              }),
            )
            .scrollIntoView(),
        );
      },
    });
  }

  function insertRawInline(){
    if(!view)return;
    const sel=view.state.selection;
    if(sel.node||!sel.$from.parent.inlineContent||sel.$from.parent!==sel.$to.parent){
      return showNotice('Inline raw LaTeX','Place the cursor, or select text, inside a single paragraph or heading.');
    }
    const saved={from:sel.from,to:sel.to};
    const initial=sel.empty?'':view.state.doc.textBetween(sel.from,sel.to,' ','');
    openTextModal('Insert inline raw LaTeX',initial,latex=>{
      const value=String(latex||'');if(!value)return;
      const max=view.state.doc.content.size;
      const from=Math.max(0,Math.min(max,saved.from));
      const to=Math.max(from,Math.min(max,saved.to));
      const node=schema.nodes.raw_inline.create({latex:value});
      let tr=view.state.tr.replaceRangeWith(from,to,node);
      try{const {NodeSelection}=PM['prosemirror-state'];tr=tr.setSelection(NodeSelection.create(tr.doc,from));}catch(_){/* insertion is still valid */}
      view.dispatch(tr.scrollIntoView());view.focus();
    },{saveLabel:'Insert',latex:true,compact:true});
  }

  function insertReference(){if(!view)return;const items=(model.labels||[]).map(x=>({label:x.label,detail:`${x.kind||''} ${x.title||''} — ${x.fileRelative||''}`.trim(),value:x.label}));openPicker('Insert reference',items,target=>insertInlineNode('reference',{command:'ref',target}));}

  function insertCitation() {
    if (view) openCitationEditor();
  }
  function openCitationEditor(node = null, pos = null) {
    closeModal();
    const entries = model.citations || [],
      selected = new Set(
        String(node?.attrs.target || '')
          .split(',')
          .map((x) => x.trim())
          .filter(Boolean),
      );
    const box = el('div', 'modal citation-modal');
    const header = el('div', 'picker-header');
    const heading = el('div', 'dialog-heading');
    heading.append(
      h('h3', '', node ? 'Edit citation' : 'Insert citation'),
      h('p', 'muted', 'Find references in your project bibliography.'),
    );
    header.append(
      heading,
      button('×', 'Close citation picker', () => cancelModal()),
    );
    box.appendChild(header);
    const search = document.createElement('input');
    search.type = 'search';
    search.className = 'citation-search';
    search.placeholder = 'Search title, author, year, or citation key…';
    search.setAttribute('aria-label', 'Search bibliography');
    box.appendChild(search);
    const controls = el('div', 'citation-controls');
    const label = el('label', 'citation-command');
    label.appendChild(document.createTextNode('Citation style'));
    const command = document.createElement('select');
    command.setAttribute('aria-label', 'Citation command');
    const commands = [
      'cite',
      'citep',
      'citet',
      'parencite',
      'textcite',
      'autocite',
      'footcite',
      'smartcite',
    ];
    if (node?.attrs.command && !commands.includes(node.attrs.command))
      commands.push(node.attrs.command);
    for (const value of commands) {
      const option = document.createElement('option');
      option.value = value;
      option.textContent = '\\' + value;
      command.appendChild(option);
    }
    command.value = node?.attrs.command || 'cite';
    label.appendChild(command);
    controls.appendChild(label);
    const count = h('span', 'muted', '');
    controls.appendChild(count);
    box.appendChild(controls);
    const list = el('div', 'citation-results');
    list.setAttribute('aria-label', 'Bibliography entries');
    box.appendChild(list);
    const selection = el('div', 'citation-selection');
    box.appendChild(selection);
    const footer = el('div', 'modal-actions');
    footer.appendChild(button('Cancel', 'Cancel citation', () => cancelModal()));
    const apply = button(
      node ? 'Apply citation' : 'Insert citation',
      'Use selected references',
      () => {
        if (!selected.size) return;
        const attrs = { command: command.value, target: [...selected].join(',') };
        closeModal();
        if (node) view.dispatch(view.state.tr.setNodeMarkup(pos, undefined, attrs));
        else insertInlineNode('citation', attrs);
        view.focus();
      },
      'primary',
    );
    footer.appendChild(apply);
    box.appendChild(footer);
    const draw = (focusKey) => {
      list.replaceChildren();
      selection.replaceChildren();
      const terms = search.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
      const matches = entries.filter((entry) => {
        const text = [entry.title, entry.author, entry.year, entry.key, entry.venue, entry.source]
          .join(' ')
          .toLowerCase();
        return terms.every((term) => text.includes(term));
      });
      count.textContent = `${matches.length} reference${matches.length === 1 ? '' : 's'}`;
      for (const entry of matches) {
        const row = el('label', `citation-result${selected.has(entry.key) ? ' selected' : ''}`);
        const check = document.createElement('input');
        check.type = 'checkbox';
        check.checked = selected.has(entry.key);
        check.setAttribute('aria-label', entry.key);
        check.onchange = () => {
          if (check.checked) selected.add(entry.key);
          else selected.delete(entry.key);
          draw(entry.key);
        };
        const body = el('div', 'citation-result-body');
        body.append(
          h('div', 'citation-result-title', entry.title || entry.key),
          h(
            'div',
            'citation-result-meta',
            [entry.author, entry.year, entry.venue].filter(Boolean).join(' · '),
          ),
        );
        const details = el('div', 'citation-result-details');
        details.append(h('code', '', entry.key), h('span', '', entry.source || ''));
        body.appendChild(details);
        row.append(check, body);
        list.appendChild(row);
      }
      if (!matches.length)
        list.appendChild(
          h(
            'div',
            'picker-empty',
            entries.length
              ? 'No matching references. Try a different search.'
              : 'No bibliography entries found. Add a .bib file to your project.',
          ),
        );
      if (!selected.size) selection.appendChild(h('span', 'muted', 'Select one or more references'));
      for (const key of selected)
        selection.appendChild(
          button(
            key + ' ×',
            'Remove ' + key,
            () => {
              selected.delete(key);
              draw();
            },
            'citation-token',
          ),
        );
      apply.disabled = !selected.size;
      if (typeof focusKey === 'string')
        list.querySelector(`input[aria-label="${cssEsc(focusKey)}"]`)?.focus();
    };
    search.oninput = draw;
    draw();
    mountModal(box);
    search.focus();
  }

  function insertInlineNode(type,attrs){view.focus();view.dispatch(view.state.tr.replaceSelectionWith(schema.nodes[type].create(attrs)).scrollIntoView());}


  function addComment() {
    if (!view) return;
    if (commentDraft) {
      switchRightTab('comments');
      document.querySelector('.comment-composer textarea')?.focus();
      return;
    }
    if (view.state.selection.empty)
      return showNotice('Add comment', 'Select text in your paper first.');
    const anchor = commentAnchor();
    if (!anchor) return showNotice('Add comment', 'Select text within one document object.');
    commentDraft = { anchor, text: '' };
    switchRightTab('comments');
    document.querySelector('.comment-composer textarea')?.focus();
    scheduleSelectionPopover();
  }

  function commentAnchor(){const sel=view.state.selection,$f=sel.$from,$t=sel.$to;let depth=0,uid='';for(let d=$f.depth;d>0;d--){const n=$f.node(d);if(n.attrs?.uid){depth=d;uid=n.attrs.uid;break;}}if(!uid||$t.node(Math.min(depth,$t.depth))!==$f.node(depth))return null;const start=$f.start(depth);const quote=view.state.doc.textBetween(sel.from,sel.to,' ','');const before=view.state.doc.textBetween(start,sel.from,' ','');return{fileRelative:model.editingFileRelative,blockUid:uid,blockType:$f.node(depth).type.name,start:before.length,end:before.length+quote.length,quote};}

  function createFigureNodeView(node) {
    if (!node.attrs.drawio) return null;
    const { dom, contentDOM } = PM['prosemirror-model'].DOMSerializer.renderSpec(document, node.type.spec.toDOM(node));
    const preview = dom.firstElementChild;
    const path = node.attrs.path;
    preview.dataset.drawio = path;
    preview.title = 'Double-click to edit in Draw.io';
    preview.draggable = false;
    if (preview.tagName === 'IMG' && diagramPreviews.has(path)) preview.src = diagramPreviews.get(path);
    preview.ondblclick = event => {
      event.preventDefault();
      sendAfterEdits({ type: 'openDrawio', uid: node.attrs.uid });
    };
    // A changed image is outside the editable caption. Keep it out of the
    // document, undo history and autosave, including during a pending edit.
    return { dom, contentDOM, ignoreMutation: m => m.type === 'attributes' && m.target === preview };
  }

  function createInlineMathNodeView(initialNode){
    let currentNode=initialNode;
    let paintedLatex=null;
    const dom=document.createElement('span');
    dom.className='pm-inline-math math-render';
    dom.contentEditable='false';
    dom.title='Click or press Enter to edit equation';
    const paint=()=>{
      const latex=currentNode.attrs.latex||'';
      if(latex===paintedLatex&&dom.dataset.mathRenderedKey)return;
      try{if(window.MathJax?.typesetClear)window.MathJax.typesetClear([dom]);}catch(_){/* no previous MathJax state */}
      paintedLatex=latex;
      dom.dataset.latex=latex;
      dom.dataset.mathRenderedKey='';
      dom.textContent=`\\(${symbols.mathSource(mathPreviewBody(latex))}\\)`;
      scheduleDirtyMath(dom,0);
    };
    paint();
    return{
      dom,
      update(next){
        if(next.type!==currentNode.type)return false;
        const changed=(next.attrs.latex||'')!==(currentNode.attrs.latex||'')||(next.attrs.delimiter||'')!==(currentNode.attrs.delimiter||'');
        currentNode=next;
        if(changed){paintedLatex=null;paint();}
        return true;
      },
      selectNode(){dom.classList.add('ProseMirror-selectednode');},
      deselectNode(){dom.classList.remove('ProseMirror-selectednode');},
      ignoreMutation(){return true;},
      stopEvent(){return false;}
    };
  }

  function isEditableAtom(n){return Boolean(n&&['inline_math','display_math','algorithm','table','raw_inline','raw_block','reference','citation'].includes(n.type?.name));}
  function editSelectedAtomOrBlock(){if(!view)return;const sel=view.state.selection;if(sel.node&&isEditableAtom(sel.node))editNodeAt(sel.node,sel.from);}
  function editNodeAt(n,pos){
    if(n.type.name==='todo')return editTodo(pos,n);
    if(n.type.name==='inline_math'||n.type.name==='display_math')return openEquationEditor(n,pos);
    if(n.type.name==='algorithm')return openTextModal('Edit algorithm LaTeX',n.attrs.latex||'',v=>{const meta=algorithmMetadataFromLatex(v);view.dispatch(view.state.tr.setNodeMarkup(pos,undefined,{...n.attrs,latex:v,caption:meta.caption,label:meta.label,displayText:algorithmDisplayFromLatex(v)}));},{saveLabel:'Apply',latex:true,large:true});
    if(n.type.name==='table')return openTextModal('Edit table LaTeX',n.attrs.latex||'',v=>{const meta=tableMetadataFromLatex(v);view.dispatch(view.state.tr.setNodeMarkup(pos,undefined,{...n.attrs,...meta,latex:v}));},{saveLabel:'Apply',latex:true,large:true});
    if(n.type.name==='raw_block')return openTextModal('Edit raw LaTeX',n.attrs.latex||'',v=>view.dispatch(view.state.tr.setNodeMarkup(pos,undefined,{...n.attrs,latex:v})),{saveLabel:'Apply',latex:true,large:true});
    if(n.type.name==='raw_inline')return openTextModal('Edit inline LaTeX',n.attrs.latex||'',v=>view.dispatch(view.state.tr.setNodeMarkup(pos,undefined,{...n.attrs,latex:v})),{saveLabel:'Apply',latex:true,compact:true});
    if(n.type.name==='reference')return openTextModal('Reference label',n.attrs.target||'',v=>view.dispatch(view.state.tr.setNodeMarkup(pos,undefined,{...n.attrs,target:v})),{saveLabel:'Apply',compact:true});
    if(n.type.name==='citation')return openCitationEditor(n,pos);
  }

  function blockInsertionAnchor(){
    if(!view)return{};
    const sel=view.state.selection,$from=sel.$from;
    if(sel.node)return{insertIndex:$from.index(0)+1};
    if($from.depth===0)return{insertIndex:$from.index(0)};
    const topIndex=$from.index(0);
    if($from.depth===1&&$from.parent.type===schema.nodes.paragraph){
      const offset=$from.parentOffset,size=$from.parent.content.size;
      if(size===0)return{insertIndex:topIndex,replaceEmpty:true};
      if(offset===0)return{insertIndex:topIndex};
      if(offset===size)return{insertIndex:topIndex+1};
      const before=pmBlockToAst($from.parent.cut(0,offset));
      const after=pmBlockToAst($from.parent.cut(offset,size));
      if(before&&after)return{insertIndex:topIndex,splitBefore:before,splitAfter:after};
    }
    return{insertIndex:topIndex+1};
  }
  function addBlock(kind,level){
    const anchor=blockInsertionAnchor();
    sendAfterEdits({type:'addBlock',afterUid:selectedUid,fileRelative:model?.editingFileRelative||'',kind,level,...anchor});
  }
  function chooseFigure(){const anchor=blockInsertionAnchor();sendAfterEdits({type:'chooseFigureFile',afterUid:selectedUid,fileRelative:model?.editingFileRelative||'',...anchor});}
  function createDrawio(){
    sendAfterEdits({type:'createDrawio',afterUid:selectedUid,fileRelative:model.editingFileRelative,...blockInsertionAnchor()});
  }
  function openBlockCommandMenu(){
    const items=[
      {label:'Chapter',detail:'Book or report chapter',value:{kind:'section',level:0}},
      {label:'Quote',detail:'Indented quotation',value:{kind:'quote'}},
      {label:'Section',detail:'Section heading',value:{kind:'section',level:1}},
      {label:'Subsection',detail:'Second-level heading',value:{kind:'section',level:2}},
      {label:'Subsubsection',detail:'Third-level heading',value:{kind:'section',level:3}},
      {label:'Paragraph',detail:'Ordinary prose block',value:{kind:'paragraph'}},
      {label:'Definition',detail:'Definition environment',value:{kind:'definition'}},
      {label:'Theorem',detail:'Theorem environment',value:{kind:'theorem'}},
      {label:'Lemma',detail:'Lemma environment',value:{kind:'lemma'}},
      {label:'Example',detail:'Example environment',value:{kind:'example'}},
      {label:'Remark',detail:'Remark environment',value:{kind:'remark'}},
      {label:'Proof',detail:'Proof environment',value:{kind:'proof'}},
      {label:'Equation',detail:'Numbered display equation',value:{action:'displayMath'}},
      {label:'Table',detail:'Table environment',value:{kind:'table'}},
      {label:'Figure',detail:'Choose an image file',value:{action:'figure'}},
      {label:'Draw.io diagram',detail:'Create an editable diagram and PDF',value:{action:'drawio'}},
      {label:'Raw LaTeX Block',detail:'Source-preserving block',value:{kind:'raw'}},
      {label:'Inline Math',detail:'Insert mathematics in this paragraph',value:{action:'inlineMath'}},
      {label:'Inline Raw LaTeX',detail:'Insert an inline LaTeX command',value:{action:'inlineRaw'}}
    ];
    openPicker('Insert at cursor',items,choice=>{
      if(choice.action==='figure')chooseFigure();
      else if(choice.action==='drawio')createDrawio();
      else if(choice.action==='displayMath')insertDisplayMath();
      else if(choice.action==='inlineMath')insertInlineMath();
      else if(choice.action==='inlineRaw')insertRawInline();
      else addBlock(choice.kind,choice.level);
    });
  }
  function handleDrop(e){const f=e.dataTransfer?.files?.[0];if(!f)return;e.preventDefault();const r=new FileReader();r.onload=()=>{const s=String(r.result||'');sendAfterEdits({type:'addFigureFile',afterUid:selectedUid,fileRelative:model?.editingFileRelative||'',name:f.name,base64:s.includes(',')?s.split(',')[1]:s});};r.readAsDataURL(f);}

  function editableMeta(field,value,cls){const x=el('div',cls);x.contentEditable='true';x.textContent=value||'';x.addEventListener('blur',()=>send({type:'updateMetadata',field,value:x.textContent||''}));return x;}
  function propertyInput(label,value,onChange){const wrap=el('label','property');wrap.appendChild(h('span','property-label',label));const input=document.createElement('input');input.value=value;input.addEventListener('change',()=>onChange(input.value));wrap.appendChild(input);return wrap;}
  function propertySelect(label,value,options,onChange,opts={}){
    const wrap=el('label','property');wrap.appendChild(h('span','property-label',label));
    const select=document.createElement('select');select.className='property-select';
    let hasValue=false;
    for(const [v,text] of options||[]){const o=document.createElement('option');o.value=String(v);o.textContent=text;o.selected=String(v)===String(value);if(o.selected)hasValue=true;select.appendChild(o);}
    if(opts.allowCustom&&!hasValue){const o=document.createElement('option');o.value=String(value||'');o.textContent=`Custom: ${value||''}`;o.selected=true;select.appendChild(o);}
    select.addEventListener('change',()=>onChange(select.value));wrap.appendChild(select);return wrap;
  }

  function changeHeadingType(uid,level){
    if(!view)return;const f=findPmNodeByUid(uid);if(!f||f.node.type!==schema.nodes.heading)return;
    const nextLevel=Math.max(0,Math.min(5,Number(level)));
    const attrs={...f.node.attrs,level:nextLevel,command:commandForLevel(nextLevel)+(f.node.attrs.command.endsWith('*')?'*':'')};
    view.dispatch(view.state.tr.setNodeMarkup(f.pos,undefined,attrs).scrollIntoView());view.focus();
  }
  function changeTheoremType(uid,env){
    if(!view)return;const f=findPmNodeByUid(uid);if(!f||f.node.type!==schema.nodes.theorem)return;
    const next=String(env||'').trim();if(!next)return;
    const attrs={...f.node.attrs,env:next,theoremLike:!isQuote(next)};
    view.dispatch(view.state.tr.setNodeMarkup(f.pos,undefined,attrs).scrollIntoView());view.focus();
  }

  function pmNodeText(node){return node.textContent||'';}
  function mergeTextAst(nodes){const out=[];for(const n of nodes){if(n.type==='text'&&out.length&&out[out.length-1].type==='text')out[out.length-1].text+=n.text;else out.push(n);}return out;}
  function inlinePlain(nodes){let s='';for(const n of nodes||[]){if(n.type==='text')s+=n.text||'';else if(n.type==='mark')s+=inlinePlain(n.children);else if(n.type==='math'||n.type==='raw')s+=n.latex||'';else if(n.type==='reference'||n.type==='citation')s+=n.target||'';else if(n.type==='hard_break')s+=' ';}return s;}
  function citationDisplay(attrs) {
    const labels = String(attrs.target || '')
      .split(',')
      .map((key) => {
        key = key.trim();
        const entry = (model?.citations || []).find((item) => item.key === key);
        if (!entry?.author) return key;
        const authors = entry.author.split(/\s+and\s+/).map((author) => {
          const name = author.replace(/[{}]/g, '').trim();
          return name.includes(',') ? name.split(',')[0] : name.split(/\s+/).at(-1);
        });
        const name = authors.length > 2 ? authors[0] + ' et al.' : authors.join(' & ');
        return [name, entry.year].filter(Boolean).join(' ');
      });
    return '[' + labels.join('; ') + ']';
  }

  function referenceDisplay(a){if(a.command==='eqref'){const v=model?.references?.[a.target];return v?`(${v})`:`(${a.target})`;}const v=model?.references?.[a.target];return v?String(v):`§${a.target}`;}
  function theoremDefinition(env){return (model?.theoremDefinitions||[]).find(d=>d?.env===env)||null;}
  function theoremDisplayName(env){return BUILTIN_THEOREM_NAMES[env]||theoremDefinition(env)?.displayName||humanEnv(env);}
  function environmentDisplayName(b){const base=theoremDisplayName(b.env),num=b.label&&model?.references?.[b.label];return num?`${base} ${num}`:base;}
  function prettyType(b){if(b.type==='section')return['Chapter','Section','Subsection','Subsubsection','Paragraph heading','Subparagraph'][b.level]||'Section';if(b.type==='environment')return theoremDisplayName(b.env);if(b.type==='algorithm')return 'Algorithm';if(b.type==='table')return 'Table';if(b.type==='list')return b.ordered?'Enumerate':'Itemize';return String(b.type||'Object').replace(/_/g,' ').replace(/^./,x=>x.toUpperCase());}
  function humanEnv(s){return String(s||'environment').replace(/\*/g,'').replace(/(^|[_-])\w/g,x=>x.replace(/[_-]/,' ').toUpperCase());}
  function clientUid(stem){return `${model?.editingFileRelative||'file'}::pm-${stem}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2,7)}`;}

  function mathRenderKey(n){
    const latex=mathPreviewBody(n?.dataset?.latex||'');
    const env=n?.classList?.contains('pm-math')?(n.dataset.env||''):'';
    return `${env}\u0000${symbols.mathSource(latex)}`;
  }
  function collectMathNodes(scope){
    const out=[];
    if(scope?.matches?.('.math-render'))out.push(scope);
    if(scope?.querySelectorAll)out.push(...scope.querySelectorAll('.math-render'));
    return [...new Set(out)].filter(n=>n?.isConnected!==false);
  }
  function dirtyMathNodes(scope){return collectMathNodes(scope).filter(n=>n.dataset.mathRenderedKey!==mathRenderKey(n));}
  function isNearMathViewport(n){
    const center=document.querySelector('.center');if(!center)return true;
    const r=n.getBoundingClientRect(),c=center.getBoundingClientRect(),margin=900;
    return r.bottom>=c.top-margin&&r.top<=c.bottom+margin;
  }
  function setupMathObserver(scope){
    if(mathObserver){mathObserver.disconnect();mathObserver=null;}
    if(typeof IntersectionObserver==='function'){
      mathObserver=new IntersectionObserver(entries=>{
        const visible=entries.filter(e=>e.isIntersecting).map(e=>e.target);
        if(visible.length)queueMathTypeset(visible);
      },{root:document.querySelector('.center')||null,rootMargin:'900px 0px'});
      for(const n of dirtyMathNodes(scope||document))mathObserver.observe(n);
    }
  }
  function scheduleDirtyMath(scope,delay=120){
    // Accumulate dirty formulas instead of letting repeated NodeView updates
    // cancel one another. This matters when a paragraph contains several
    // inline formulas and ProseMirror updates their views in one transaction.
    for(const n of dirtyMathNodes(scope||document))pendingMathNodes.add(n);
    clearTimeout(mathScanTimer);
    mathScanTimer=setTimeout(()=>{
      const dirty=[...pendingMathNodes].filter(n=>n?.isConnected&&n.dataset.mathRenderedKey!==mathRenderKey(n));
      pendingMathNodes.clear();
      if(!dirty.length)return;
      if(mathObserver)for(const n of dirty)mathObserver.observe(n);
      const near=dirty.filter(isNearMathViewport);
      if(near.length)queueMathTypeset(near);
    },Math.max(0,delay));
  }

  function queueMathTypeset(nodes){
    const unique=[...new Set(nodes||[])].filter(n=>n?.isConnected&&n.dataset.mathRenderedKey!==mathRenderKey(n));
    if(!unique.length)return mathTypesetChain;
    mathTypesetChain=mathTypesetChain.then(()=>typesetMathNodes(unique)).catch(e=>console.warn('MathJax',e));
    return mathTypesetChain;
  }
  async function typesetMathNodes(nodes){
    if(!window.MathJax?.typesetPromise){setTimeout(()=>scheduleDirtyMath(document,0),120);return;}
    const dirty=(nodes||[]).filter(n=>n?.isConnected&&n.dataset.mathRenderedKey!==mathRenderKey(n));if(!dirty.length)return;
    const keys=new Map();
    try{
      if(window.MathJax.typesetClear)window.MathJax.typesetClear(dirty);
      for(const n of dirty){
        keys.set(n, mathRenderKey(n));
        const latex = n.dataset.latex || '';
        n.textContent = n.classList.contains('pm-math')
          ? mathPreviewSource({ latex, env: n.dataset.env })
          : '\\(' + symbols.mathSource(mathPreviewBody(latex)) + '\\)';
      }
      await window.MathJax.typesetPromise(dirty);
      for(const n of dirty){if(!n.isConnected)continue;n.dataset.mathRenderedKey=keys.get(n)||mathRenderKey(n);mathObserver?.unobserve(n);}
    }catch(e){console.warn('MathJax',e);}
  }
  async function typesetMath(scope){return queueMathTypeset(dirtyMathNodes(scope||document));}

  function algorithmDisplayFromLatex(raw){
    let s=String(raw||'').replace(/\r/g,'');
    s=s.replace(/\\begin\s*\{(?:algorithm\*?|algorithmic\*?|algorithmicx)\}(?:\[[^\]]*\])?/g,'');
    s=s.replace(/\\end\s*\{(?:algorithm\*?|algorithmic\*?|algorithmicx)\}/g,'');
    s=s.replace(/\\(?:caption|label)\s*\{[^{}]*\}/g,'');
    const simple=[['Statex',''],['State',''],['Require','Require: '],['Ensure','Ensure: '],['Return','return '],['Else','else\n'],['EndIf','end if\n'],['EndFor','end for\n'],['EndWhile','end while\n'],['EndProcedure','end procedure\n'],['EndFunction','end function\n']];
    for(const [cmd,repl] of simple)s=s.replace(new RegExp('\\\\'+cmd+'\\b[ \t]*','gi'),repl);
    const braced=[['If',x=>`if ${x} then`],['ElsIf',x=>`else if ${x} then`],['For',x=>`for ${x}`],['ForAll',x=>`for all ${x}`],['While',x=>`while ${x}`],['KwData',x=>`Data: ${x}`],['KwResult',x=>`Result: ${x}`],['KwIn',x=>`Input: ${x}`],['KwOut',x=>`Output: ${x}`]];
    for(const [cmd,fn] of braced)s=s.replace(new RegExp('\\\\'+cmd+'\\s*\\{([^{}]*)\\}','gi'),(_m,x)=>fn(x));
    return s.replace(/^[ \t]+/gm,'').replace(/[ \t]+$/gm,'').replace(/\n{3,}/g,'\n\n').trim();
  }

  function promptReply(id){openTextModal('Reply to comment','',text=>{if(text.trim())sendAfterEdits({type:'commentReply',id,text:text.trim()});},{saveLabel:'Reply'});}
  function escapeHtml(value){return String(value||'').replace(/[&<>]/g,ch=>({'&':'&amp;','<':'&lt;','>':'&gt;'}[ch]));}
  function highlightEquationLatex(value){return escapeHtml(value).replace(/(\\[A-Za-z@]+|\\.)/g,'<span class="latex-command">$1</span>').replace(/([{}\[\]])/g,'<span class="latex-brace">$1</span>').replace(/\b(\d+(?:\.\d+)?)\b/g,'<span class="latex-number">$1</span>');}
  function validateEquationLatex(source){
    const errors=[],stack=[];
    for(let i=0;i<source.length;i++){if(source[i]==='\\'){i++;continue;}if(source[i]==='{')stack.push(i);else if(source[i]==='}'){if(!stack.length)errors.push(`Unexpected } at character ${i+1}`);else stack.pop();}}
    if(stack.length)errors.push(`${stack.length} unclosed { brace${stack.length===1?'':'s'}`);
    const begins=[...source.matchAll(/\\begin\s*\{([^}]+)\}/g)].map(x=>x[1]);
    const ends=[...source.matchAll(/\\end\s*\{([^}]+)\}/g)].map(x=>x[1]).reverse();
    if(begins.join('|')!==ends.join('|'))errors.push('Environment begin/end pairs do not match');
    return errors;
  }
  function openEquationEditor(node, pos, options = {}) {
    closeModal();
    let inline = node.type.name === 'inline_math';
    const box = el('div', 'modal equation-editor-modal');
    const header = el('div', 'picker-header'),
      heading = el('div', 'dialog-heading');
    heading.append(
      h('h3', '', 'Equation editor'),
      h('p', 'muted', 'Write LaTeX and see your equation as you type.'),
    );
    header.append(
      heading,
      button('×', 'Close equation editor', () => cancelModal()),
    );
    box.appendChild(header);
    const modes = el('div', 'equation-mode-bar');
    const inlineButton = button('Inline', 'Equation within text', () => setMode(true), 'mode-tab');
    const displayButton = button(
      'Display',
      'Equation on its own line',
      () => setMode(false),
      'mode-tab',
    );
    inlineButton.disabled = !options.allowModeChange && !inline;
    displayButton.disabled = !options.allowModeChange && inline;
    modes.append(inlineButton, displayButton);
    const environment = document.createElement('select');
    environment.setAttribute('aria-label', 'Equation environment');
    const environments = [
      ['', 'Display math'],
      ['equation', 'Numbered equation'],
      ['equation*', 'Unnumbered equation'],
      ['align', 'Aligned equations'],
      ['align*', 'Aligned, unnumbered'],
      ['gather*', 'Centered equations'],
    ];
    if (node.attrs.env && !environments.some(([value]) => value === node.attrs.env))
      environments.push([node.attrs.env, node.attrs.env]);
    for (const [value, label] of environments) {
      const option = document.createElement('option');
      option.value = value;
      option.textContent = label;
      environment.appendChild(option);
    }
    environment.value = node.attrs.env || '';
    modes.appendChild(environment);
    box.appendChild(modes);
    const grid = el('div', 'equation-grid'),
      left = el('div', 'equation-code-column'),
      right = el('div', 'equation-preview-column');
    left.appendChild(h('div', 'equation-pane-label', 'LATEX SOURCE'));
    right.appendChild(h('div', 'equation-pane-label', 'LIVE PREVIEW'));
    const templates = el('div', 'equation-templates');
    const snippets = [
      ['Fraction', '\\frac{a}{b}'],
      ['Root', '\\sqrt{x}'],
      ['Sum', '\\sum_{i=1}^{n} x_i'],
      ['Integral', '\\int_{a}^{b} f(x)\\,dx'],
      ['Matrix', '\\begin{bmatrix}a & b \\\\ c & d\\end{bmatrix}'],
      ['Cases', '\\begin{cases}x & x > 0 \\\\ 0 & x \\leq 0\\end{cases}'],
    ];
    for (const [label, snippet] of snippets)
      templates.appendChild(
        button(
          label,
          'Insert ' + label.toLowerCase(),
          () => {
            ta.setRangeText(snippet, ta.selectionStart, ta.selectionEnd, 'end');
            update();
            ta.focus();
          },
          'template-button',
        ),
      );
    left.appendChild(templates);
    const shell = el('div', 'equation-code-shell'),
      highlight = document.createElement('pre'),
      ta = document.createElement('textarea');
    ta.value = node.attrs.latex || '';
    ta.wrap = 'soft';
    ta.spellcheck = false;
    ta.setAttribute('aria-label', 'Equation LaTeX source');
    ta.placeholder = '\\frac{a}{b} + \\sqrt{x}';
    shell.append(highlight, ta);
    left.appendChild(shell);
    const completions = el('div', 'equation-completions');
    completions.hidden = true;
    left.appendChild(completions);
    const diagnostics = el('div', 'equation-diagnostics');
    diagnostics.setAttribute('aria-live', 'polite');
    left.appendChild(diagnostics);
    const preview = el('div', 'equation-preview');
    preview.setAttribute('aria-label', 'Equation preview');
    right.appendChild(preview);
    right.appendChild(h('p', 'equation-help', 'Project math macros are available in the preview.'));
    grid.append(left, right);
    box.appendChild(grid);
    const footer = el('div', 'modal-actions');
    footer.appendChild(h('span', 'keyboard-hint', 'Esc to cancel · ⌘ / Ctrl + Enter to apply'));
    footer.appendChild(button('Cancel', 'Cancel equation', () => cancelModal()));
    const apply = button(
      pos == null ? 'Insert equation' : 'Apply equation',
      'Apply equation',
      () => {
        if (!ta.value.trim()) return;
        const attrs = { ...node.attrs, latex: ta.value };
        if (inline) {
          attrs.delimiter = attrs.delimiter || 'paren';
          delete attrs.env;
        } else {
          attrs.env = environment.value;
          attrs.delimiter = node.attrs.delimiter || 'bracket';
        }
        closeModal();
        if (options.onApply) options.onApply(attrs, inline);
        else {
          view.dispatch(view.state.tr.setNodeMarkup(pos, undefined, attrs));
          // Render this edit before the next paint instead of showing raw TeX
          // (including project macros) during the normal typing debounce.
          queueMathTypeset([view.nodeDOM(pos)]);
        }
        view.focus();
      },
      'primary',
    );
    footer.appendChild(apply);
    box.appendChild(footer);
    const commands = [
      '\\bm',
      '\\alpha',
      '\\beta',
      '\\gamma',
      '\\delta',
      '\\epsilon',
      '\\theta',
      '\\lambda',
      '\\mu',
      '\\pi',
      '\\sigma',
      '\\phi',
      '\\omega',
      '\\frac',
      '\\sqrt',
      '\\sum',
      '\\prod',
      '\\int',
      '\\lim',
      '\\left',
      '\\right',
      '\\mathbf',
      '\\mathrm',
      '\\text',
      '\\begin',
      '\\end',
    ];
    let previewTimer = null,
      previewGeneration = 0;
    const renderPreview = async (generation) => {
      if (!box.isConnected || generation !== previewGeneration) return;
      const latex = ta.value;
      if (!latex.trim()) {
        preview.replaceChildren(h('div', 'preview-empty', 'Your equation will appear here'));
        return;
      }
      if (!window.MathJax?.tex2svgPromise) {
        preview.textContent = latex;
        return;
      }
      let source = symbols.mathSource(mathPreviewBody(latex));
      if (!inline && environment.value)
        source = `\\begin{${environment.value}}\n${source}\n\\end{${environment.value}}`;
      try {
        const output = await window.MathJax.tex2svgPromise(source, { display: !inline });
        if (!box.isConnected || generation !== previewGeneration) return;
        preview.replaceChildren(output);
        const error = output.querySelector('[data-mjx-error]');
        if (error) {
          diagnostics.textContent = error.getAttribute('data-mjx-error') || 'Check the LaTeX syntax.';
          diagnostics.className = 'equation-diagnostics error';
        }
      } catch (error) {
        if (box.isConnected && generation === previewGeneration) {
          preview.replaceChildren(
            h('div', 'preview-error', error.message || 'Could not render equation.'),
          );
        }
      }
    };
    const update = () => {
      highlight.innerHTML = highlightEquationLatex(ta.value) + (ta.value.endsWith('\n') ? ' ' : '');
      highlight.scrollTop = ta.scrollTop;
      highlight.scrollLeft = ta.scrollLeft;
      const errors = validateEquationLatex(ta.value);
      diagnostics.textContent = errors.length
        ? errors.join(' · ')
        : ta.value.trim()
          ? 'Syntax looks balanced.'
          : 'Start typing or choose a template.';
      diagnostics.className = `equation-diagnostics ${errors.length ? 'error' : 'ok'}`;
      apply.disabled = !ta.value.trim();
      clearTimeout(previewTimer);
      previewTimer = setTimeout(() => renderPreview(previewGeneration), 140);
      previewGeneration++;
      const at = ta.selectionStart,
        prefix = /\\[A-Za-z@]*$/.exec(ta.value.slice(0, at))?.[0];
      completions.replaceChildren();
      const macros = (model.mathMacros || []).map((item) => '\\' + item.name);
      const matches = prefix
        ? [...new Set([...commands, ...macros])]
            .filter((value) => value.startsWith(prefix) && value !== prefix)
            .slice(0, 8)
        : [];
      for (const value of matches)
        completions.appendChild(
          button(value, value, () => {
            ta.setRangeText(value, at - prefix.length, at, 'end');
            update();
            ta.focus();
          }),
        );
      completions.hidden = !matches.length;
    };
    function setMode(value) {
      inline = value;
      inlineButton.classList.toggle('active', inline);
      displayButton.classList.toggle('active', !inline);
      environment.hidden = inline;
      update();
    }
    ta.addEventListener('input', update);
    ta.addEventListener('click', update);
    ta.addEventListener('scroll', () => {
      highlight.scrollTop = ta.scrollTop;
      highlight.scrollLeft = ta.scrollLeft;
    });
    ta.addEventListener('keydown', (event) => {
      if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
        event.preventDefault();
        apply.click();
      } else if (event.key === 'Tab' && !event.shiftKey) {
        event.preventDefault();
        ta.setRangeText('  ', ta.selectionStart, ta.selectionEnd, 'end');
        update();
      }
    });
    environment.onchange = update;
    mountModal(box, options.onCancel);
    setMode(inline);
    ta.focus();
    ta.select();
  }
  function mountModal(box, onCancel = null) {
    modalReturnFocus = document.activeElement;
    modalCancel = onCancel;
    modal = el('div', 'modal-backdrop');
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-modal', 'true');
    const title = box.querySelector('h3');
    if (title) {
      title.id = 'paper-dialog-title';
      box.setAttribute('aria-labelledby', title.id);
    }
    modal.appendChild(box);
    document.body.appendChild(modal);
    scheduleSelectionPopover();
  }
  function cancelModal() {
    const cancel = modalCancel;
    closeModal();
    cancel?.();
    view?.focus();
  }

  function openTextModal(title,value,onSave,options={}){closeModal();modal=el('div','modal-backdrop');const box=el('div',`modal${options.large?' latex-editor-modal':''}${options.compact?' compact-editor-modal':''}`);box.appendChild(h('h3','',title));const ta=document.createElement('textarea');ta.value=value||'';ta.spellcheck=options.latex?false:true;if(options.latex)ta.className='latex-textarea';box.appendChild(ta);const a=el('div','modal-actions');let finished=false;const cancel=()=>{if(finished)return;finished=true;closeModal();options.onCancel?.();};const save=()=>{if(finished)return;finished=true;const v=ta.value;closeModal();onSave(v);};a.appendChild(button('Cancel','Cancel',cancel));a.appendChild(button(options.saveLabel||'Save',options.saveLabel||'Save',save,'primary'));box.appendChild(a);modal.appendChild(box);document.body.appendChild(modal);ta.addEventListener('keydown',e=>{if((e.metaKey||e.ctrlKey)&&e.key==='Enter'){e.preventDefault();save();}else if(e.key==='Escape'){e.preventDefault();cancel();}});ta.focus();}
  function openConfirmModal(title,message,onConfirm){closeModal();modal=el('div','modal-backdrop');const box=el('div','modal');box.appendChild(h('h3','',title));box.appendChild(h('p','',message));const a=el('div','modal-actions');a.appendChild(button('Cancel','Cancel',closeModal));a.appendChild(button('Delete','Confirm',()=>{closeModal();onConfirm();},'danger'));box.appendChild(a);modal.appendChild(box);document.body.appendChild(modal);}
  function showReportedError(title,msg){
    const report=msg?.reportRelative||'';const incident=msg?.incidentId||'';
    let message=msg?.message||'Unknown error';
    if(incident)message+=`\n\nDiagnostic incident: ${incident}`;
    if(report)message+=`\nReport: ${report}`;
    showNotice(title,message,report?[{label:'Open diagnostic report',run:()=>{send({type:'openDiagnostic',reportRelative:report});closeModal();}}]:[]);
  }
  function showNotice(title,message,actions=[]){closeModal();modal=el('div','modal-backdrop');const box=el('div','modal');box.appendChild(h('h3','',title));const p=h('p','',message);p.style.whiteSpace='pre-wrap';box.appendChild(p);const a=el('div','modal-actions');for(const action of actions)a.appendChild(button(action.label,action.label,action.run));a.appendChild(button('OK','OK',closeModal,'primary'));box.appendChild(a);modal.appendChild(box);document.body.appendChild(modal);}
  function openPicker(title,items,onPick){closeModal();modal=el('div','modal-backdrop');const box=el('div','modal picker picker-polished');const header=el('div','picker-header');header.appendChild(h('h3','',title));header.appendChild(button('×','Close',closeModal));box.appendChild(header);const search=document.createElement('input');search.className='picker-search';search.placeholder='Search title, author, year, or key…';box.appendChild(search);const list=el('div','picker-list');box.appendChild(list);function draw(){list.innerHTML='';const q=search.value.trim().toLowerCase();const matches=items.filter(x=>(x.search||`${x.label} ${x.detail||''}`).toLowerCase().includes(q)).slice(0,200);for(const it of matches){const row=el('button','picker-row');row.appendChild(h('strong','picker-title',it.label));row.appendChild(h('span','picker-detail',it.detail||''));row.onclick=()=>{const value=it.value;closeModal();onPick(value);};list.appendChild(row);}if(!matches.length)list.appendChild(h('div','picker-empty','No matches.'));}search.oninput=draw;search.onkeydown=event=>{if(event.key==='Escape'){event.preventDefault();closeModal();}};draw();modal.appendChild(box);document.body.appendChild(modal);search.focus();}
  function closeModal() {
    const focus = modalReturnFocus;
    modal?.remove();
    modal = null;
    modalCancel = null;
    modalReturnFocus = null;
    // The browser can scroll to the start of the contenteditable before
    // ProseMirror restores its selection, even when the equation is visible.
    if (focus?.isConnected) focus.focus({ preventScroll: true });
    scheduleSelectionPopover();
  }

  function setStatus(s){const x=$('#status');if(x){x.textContent=s;x.dataset.state=s==='Saved'?'saved':s==='Modified'||s==='Saving…'?'pending':'notice';}}
  function button(text,title,onClick,cls=''){const b=el('button',`tool-button ${cls}`);b.type='button';b.textContent=text;b.title=title;b.onmousedown=e=>e.preventDefault();b.onclick=e=>{e.preventDefault();onClick(e);};return b;}
  function menuButton(text,items){const w=el('div','menu-wrap');const b=button(text,text,()=>w.classList.toggle('open'));w.appendChild(b);const m=el('div','menu');for(const [l,f]of items)m.appendChild(button(l,l,()=>{w.classList.remove('open');f();}));w.appendChild(m);return w;}
  function sep(){return el('span','toolbar-sep');}
  function h(tag,cls,text){const x=el(tag,cls);x.textContent=text;return x;}
  function el(tag,cls){const x=document.createElement(tag);if(cls)x.className=cls;return x;}
  function cssEsc(s){return window.CSS?.escape?CSS.escape(String(s)):String(s).replace(/["\\]/g,'\\$&');}
})();
