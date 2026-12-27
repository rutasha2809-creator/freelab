/* FreeLab regular tasks. Independent of financial records. */
(function(root){
  'use strict';
  const labels={once:'Разово',daily:'Ежедневно',weekdays:'По будням',weekly:'Раз в неделю',monthly:'Раз в месяц'};
  const statusLabels={pending:'Ожидает',done:'Выполнено',skipped:'Пропущено'};
  const dateIn=(zone='Europe/Moscow',now=new Date())=>{
    const f=new Intl.DateTimeFormat('en-CA',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit'});
    const p=Object.fromEntries(f.formatToParts(now).map(x=>[x.type,x.value])); return p.year+'-'+p.month+'-'+p.day;
  };
  const displayDate=d=>d?d.split('-').reverse().join('.'):'';
  const safe=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const group=(occ,templates,now=new Date())=>{
    const m=new Map(templates.map(t=>[t.id,t]));
    const out={today:[],overdue:[],done:[],skipped:[]};
    for(const o of occ){
      if(o.status==='done'||o.status==='skipped'){out[o.status].push(o);continue;}
      const td=dateIn(o.timezone||m.get(o.template_id)?.timezone||'Europe/Moscow',now);
      (o.due_date<td?out.overdue:out.today).push(o);
    }
    out.today.sort((a,b)=>a.due_date.localeCompare(b.due_date)||String(a.due_time||'23:59').localeCompare(String(b.due_time||'23:59'))||a.title.localeCompare(b.title,'ru'));
    out.overdue.sort((a,b)=>a.due_date.localeCompare(b.due_date));
    for(const k of ['done','skipped'])out[k].sort((a,b)=>b.due_date.localeCompare(a.due_date));
    return out;
  };
  if(typeof module!=='undefined'&&module.exports)module.exports={dateIn,group,safe};
  if(!root.document)return;
  let api=null, uid=null, clients=[], templates=[], occurrences=[], busy=false, loading=null, version=0, filter='today';
  let lastLoad=0;
  const $=id=>document.getElementById(id);
  const el=()=>$('view-tasks');
  const err=(e)=>{console.error('FreeLab tasks',e?.code||'error'); if($('flTaskError'))$('flTaskError').textContent='Не удалось загрузить или сохранить задачи. Проверьте подключение и доступ к модулю. Финансовые данные не изменялись.';};
  const check=r=>{if(r.error)throw r.error;return r.data;};
  const loadPages=async(table,order,columns='*')=>{
    let rows=[]; for(let i=0;;i+=300){
      const arr=check(await api.from(table).select(columns).order(order,{ascending:false}).order('id',{ascending:true}).range(i,i+299))||[];
      rows.push(...arr);if(arr.length<300)break;
    } return rows;
  };
  function clientOptions(selected=''){
    const active=clients.filter(c=>!c.endedAt&&!c.isDemo);
    $('flTaskClient').innerHTML='<option value="">Без заказчика / личная</option>'+active.map(c=>'<option value="'+safe(c.id)+'">'+safe(c.name)+'</option>').join('');
    if(selected&&!active.find(c=>c.id===selected)) {
      const o=document.createElement('option');o.value=selected;o.textContent='Неактивный заказчик';o.disabled=true;$('flTaskClient').append(o);
    }
    $('flTaskClient').value=selected||'';
  }
  function showForm(t=null){
    if(!uid)return;
    $('flTaskEditor').hidden=false;
    $('flTaskForm').reset();$('flTaskId').value=t?.id||'';
    $('flTaskFormTitle').textContent=t?'Изменить шаблон (с завтрашнего дня)':'Новая задача';
    clientOptions(t?.client_id||'');$('flTaskTitle').value=t?.title||'';
    $('flTaskCadence').value=t?.cadence||'daily';$('flTaskWeekday').value=t?.weekday||1;
    $('flTaskMonthday').value=t?.monthday||1;$('flTaskTimezone').value=t?.timezone||'Europe/Moscow';
    $('flTaskStart').value=t?.start_date||dateIn();$('flTaskTime').value=t?.due_time?.slice(0,5)||'';
    if(t){let td=dateIn(t.timezone);const d=new Date(td+'T12:00:00Z');d.setUTCDate(d.getUTCDate()+1);const next=d.toISOString().slice(0,10);$('flTaskStart').value=t.start_date>next?t.start_date:next;}
    cadenceChanged();$('flTaskTitle').focus();
  }
  function cadenceChanged(){
    $('flTaskWeekdayWrap').hidden=$('flTaskCadence').value!=='weekly';
    $('flTaskMonthdayWrap').hidden=$('flTaskCadence').value!=='monthly';
  }
  function render(){
    if(!el())return;
    if(!uid){templates=[];occurrences=[];$('flTaskRows').replaceChildren();$('flTaskTemplates').replaceChildren();$('flTaskDashboard').hidden=true;return;}
    const g=group(occurrences,templates);
    for(const k of Object.keys(g)) $('flCount-'+k).textContent=g[k].length;
    $('flTaskDashboard').hidden=false;
    $('flTaskDashSummary').textContent='Сегодня: '+g.today.length+' • Просрочено: '+g.overdue.length;
    $('flTaskRows').innerHTML=g[filter].length?g[filter].map(o=>'<article class="fl-taskrow"><div><strong>'+safe(o.title)+'</strong><small>'+safe(o.client_name||'Личная')+' · '+displayDate(o.due_date)+(o.due_time?' '+safe(o.due_time.slice(0,5)):'')+' · '+statusLabels[o.status]+'</small></div><div class="fl-taskactions">'+(o.status==='pending'?'<button class="btn btn--dark btn--small" data-status="done" data-id="'+safe(o.id)+'">Готово</button><button class="btn btn--outline btn--small" data-status="skipped" data-id="'+safe(o.id)+'">Пропустить</button>':'<button class="btn btn--outline btn--small" data-status="pending" data-id="'+safe(o.id)+'">Вернуть</button>')+'</div></article>').join(''):'<p class="fl-taskempty">Задач в этом разделе нет.</p>';
    $('flTaskTemplates').innerHTML=templates.filter(t=>!t.archived).map(t=>'<article class="fl-taskrow"><div><strong>'+safe(t.title)+'</strong><small>'+safe(t.client_name||'Личная')+' · '+labels[t.cadence]+(t.cadence==='weekly'?' ('+['','Пн','Вт','Ср','Чт','Пт','Сб','Вс'][t.weekday]+')':t.cadence==='monthly'?' ('+t.monthday+' число)':'')+' · с '+displayDate(t.start_date)+(t.due_time?' · '+safe(t.due_time.slice(0,5)):'')+(t.paused?' · Пауза':'')+'</small></div><div class="fl-taskactions"><button class="btn btn--outline btn--small" data-edit="'+safe(t.id)+'">Изменить</button><button class="btn btn--outline btn--small" data-mode="'+(t.paused?'resume':'pause')+'" data-id="'+safe(t.id)+'">'+(t.paused?'Возобновить':'Пауза')+'</button><button class="btn btn--outline btn--small" data-mode="archive" data-id="'+safe(t.id)+'">В архив</button></div></article>').join('')||'<p class="fl-taskempty">Добавьте первую регулярную задачу.</p>';
  }
  async function refresh(force=false){
    if(!api||!uid||!el())return;
    if(loading)return loading;
    if(!force&&Date.now()-lastLoad<30000)return;
    const v=version,u=uid;
    $('flTaskError').textContent='';$('flTaskLoading').hidden=false;
    const work=(async()=>{
      try{
        check(await api.rpc('fl_task_sync'));
        const [ts,os]=await Promise.all([loadPages('fl_task_templates','created_at'),loadPages('fl_task_occurrences','due_date')]);
        if(v!==version||u!==uid)return;
        templates=ts;occurrences=os;lastLoad=Date.now();render();
      }catch(e){if(v===version&&u===uid)err(e);}
      finally{if(v===version&&u===uid){$('flTaskLoading').hidden=true;loading=null;}}
    })();
    loading=work;return work;
  }
  async function action(name,args){
    if(busy||!uid)return false;
    busy=true;const v=version;const view=el();view.setAttribute('aria-busy','true');
    try{check(await api.rpc(name,args));if(v!==version)return false;await refresh(true);return true;}
    catch(e){if(v===version)err(e);return false;}
    finally{if(v===version){busy=false;view.removeAttribute('aria-busy');}}
  }
  function reset(){
    version++;uid=null;clients=[];templates=[];occurrences=[];loading=null;lastLoad=0;busy=false;
    if(el()){ $('flTaskEditor').hidden=true;$('flTaskForm').reset();$('flTaskError').textContent='';$('flTaskLoading').hidden=true;el().removeAttribute('aria-busy');render(); }
  }
  function configure(db,user,cs){
    if(!el()||!user)return;
    if(uid!==user){reset();api=db;uid=user;clients=cs||[];filter='today';setFilter('today');refresh(true);}
    else {clients=cs||[];}
    if(!$('flTaskEditor').hidden)clientOptions($('flTaskClient').value);
  }
  function setFilter(k){
    filter=k;document.querySelectorAll('[data-fl-filter]').forEach(x=>{x.classList.toggle('is-active',x.dataset.flFilter===k);x.setAttribute('aria-pressed',String(x.dataset.flFilter===k));});render();
  }
  function init(){
    if(!el())return;
    $('flTaskNew').addEventListener('click',()=>showForm());
    $('flTaskCancel').addEventListener('click',()=>$('flTaskEditor').hidden=true);
    $('flTaskCadence').addEventListener('change',cadenceChanged);
    $('flTaskRefresh').addEventListener('click',()=>refresh(true));
    $('flTaskDashOpen').addEventListener('click',()=>document.querySelector('.navlink[data-view="tasks"]').click());
    document.querySelector('.navlink[data-view="tasks"]').addEventListener('click',()=>refresh(true));
    document.querySelectorAll('[data-fl-filter]').forEach(x=>x.addEventListener('click',()=>setFilter(x.dataset.flFilter)));
    $('flTaskForm').addEventListener('submit',async e=>{
      e.preventDefault();const cadence=$('flTaskCadence').value;
      const ok=await action('fl_task_save',{p_id:$('flTaskId').value||null,p_client_id:$('flTaskClient').value||null,p_title:$('flTaskTitle').value.trim(),p_cadence:cadence,p_weekday:cadence==='weekly'?Number($('flTaskWeekday').value):null,p_monthday:cadence==='monthly'?Number($('flTaskMonthday').value):null,p_start:$('flTaskStart').value,p_timezone:$('flTaskTimezone').value,p_due_time:$('flTaskTime').value||null});
      if(ok)$('flTaskEditor').hidden=true;
    });
    $('flTaskRows').addEventListener('click',e=>{const b=e.target.closest('[data-status]');if(b)action('fl_task_status',{p_id:b.dataset.id,p_status:b.dataset.status});});
    $('flTaskTemplates').addEventListener('click',e=>{
      const edit=e.target.closest('[data-edit]');if(edit){showForm(templates.find(t=>t.id===edit.dataset.edit));return;}
      const b=e.target.closest('[data-mode]');if(!b)return;
      if(b.dataset.mode==='archive'&&!window.confirm('Прекратить формирование новых задач? История сохранится.'))return;
      action('fl_task_mode',{p_id:b.dataset.id,p_mode:b.dataset.mode});
    });
    document.addEventListener('visibilitychange',()=>{if(!document.hidden)refresh();});
    window.addEventListener('focus',()=>refresh());
    window.setInterval(()=>{if(!document.hidden)refresh(true);},5*60*1000);
  }
  root.FreeLabTasks={configure,reset,refresh};init();
})(typeof window==='undefined'?globalThis:window);
