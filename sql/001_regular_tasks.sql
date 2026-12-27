
-- FreeLab 2.0: independent task ledger. No writes to clients/payments.
BEGIN;
CREATE TABLE IF NOT EXISTS public.fl_task_templates (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 owner_id uuid NOT NULL DEFAULT auth.uid(),
 client_id uuid, client_name text NOT NULL DEFAULT '',
 title text NOT NULL CHECK (length(trim(title)) BETWEEN 1 AND 240),
 cadence text NOT NULL CHECK (cadence IN ('once','daily','weekdays','weekly','monthly')),
 weekday smallint CHECK (weekday BETWEEN 1 AND 7),
 monthday smallint CHECK (monthday BETWEEN 1 AND 31),
 start_date date NOT NULL,
 next_date date NOT NULL,
 timezone text NOT NULL DEFAULT 'Europe/Moscow',
 due_time time,
 paused boolean NOT NULL DEFAULT false,
 archived boolean NOT NULL DEFAULT false,
 created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(owner_id,id),
 CHECK (cadence <> 'weekly' OR weekday IS NOT NULL),
 CHECK (cadence <> 'monthly' OR monthday IS NOT NULL)
);
CREATE TABLE IF NOT EXISTS public.fl_task_occurrences (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 owner_id uuid NOT NULL DEFAULT auth.uid(),
 template_id uuid NOT NULL,
 due_date date NOT NULL,
 due_time time,
 timezone text NOT NULL DEFAULT 'Europe/Moscow',
 title text NOT NULL,
 client_id uuid, client_name text NOT NULL DEFAULT '',
 status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','done','skipped')),
 completed_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(template_id,due_date),
 FOREIGN KEY(owner_id,template_id) REFERENCES public.fl_task_templates(owner_id,id) ON DELETE RESTRICT,
 CHECK ((status = 'done') = (completed_at IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS fl_task_occ_owner_due_idx ON public.fl_task_occurrences(owner_id,due_date DESC);
ALTER TABLE public.fl_task_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.fl_task_occurrences ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS fl_task_templates_own ON public.fl_task_templates;
CREATE POLICY fl_task_templates_own ON public.fl_task_templates FOR SELECT TO authenticated USING (owner_id=auth.uid());
DROP POLICY IF EXISTS fl_task_occ_own ON public.fl_task_occurrences;
CREATE POLICY fl_task_occ_own ON public.fl_task_occurrences FOR SELECT TO authenticated USING (owner_id=auth.uid());
REVOKE ALL ON public.fl_task_templates,public.fl_task_occurrences FROM PUBLIC,anon,authenticated;
GRANT SELECT ON public.fl_task_templates,public.fl_task_occurrences TO authenticated;

-- Internal helper: lock template and materialize occurrences through its own local date.
CREATE OR REPLACE FUNCTION public.fl_task_sync_one(p_id uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE r public.fl_task_templates%ROWTYPE; d date; td date; inactive boolean;
BEGIN
 SELECT * INTO r FROM public.fl_task_templates WHERE id=p_id AND owner_id=auth.uid() FOR UPDATE;
 IF NOT FOUND OR r.archived THEN RETURN; END IF;
 td := (now() AT TIME ZONE r.timezone)::date;
 IF r.next_date > td THEN RETURN; END IF;
 inactive := r.client_id IS NOT NULL AND NOT EXISTS
  (SELECT 1 FROM public.clients c WHERE c.id=r.client_id AND c.owner_id=r.owner_id AND c.ended_at IS NULL);
 FOR d IN SELECT r.next_date + n FROM generate_series(0,td-r.next_date) AS n
 LOOP
  IF (r.cadence='once' AND d=r.start_date)
    OR r.cadence='daily'
    OR (r.cadence='weekdays' AND extract(isodow FROM d) <= 5)
    OR (r.cadence='weekly' AND extract(isodow FROM d)=r.weekday)
    OR (r.cadence='monthly' AND extract(day FROM d)=least(r.monthday,extract(day FROM (date_trunc('month',d)+interval '1 month - 1 day'))))
  THEN
   INSERT INTO public.fl_task_occurrences(owner_id,template_id,due_date,due_time,timezone,title,client_id,client_name,status)
   VALUES(r.owner_id,r.id,d,r.due_time,r.timezone,r.title,r.client_id,r.client_name,CASE WHEN r.paused OR inactive THEN 'skipped' ELSE 'pending' END)
   ON CONFLICT(template_id,due_date) DO NOTHING;
  END IF;
 END LOOP;
 UPDATE public.fl_task_templates SET next_date=td+1 WHERE id=r.id AND owner_id=r.owner_id;
END $$;
REVOKE ALL ON FUNCTION public.fl_task_sync_one(uuid) FROM PUBLIC,anon,authenticated;

CREATE OR REPLACE FUNCTION public.fl_task_sync() RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE tid uuid;
BEGIN
 IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Authentication required'; END IF;
 FOR tid IN SELECT id FROM public.fl_task_templates WHERE owner_id=auth.uid() AND NOT archived ORDER BY id LOOP
   PERFORM public.fl_task_sync_one(tid);
 END LOOP;
END $$;
REVOKE ALL ON FUNCTION public.fl_task_sync() FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.fl_task_sync() TO authenticated;

CREATE OR REPLACE FUNCTION public.fl_task_save(
 p_id uuid,p_client_id uuid,p_title text,p_cadence text,p_weekday smallint,p_monthday smallint,p_start date,p_timezone text,p_due_time time
) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE old public.fl_task_templates%ROWTYPE; cname text := ''; td date; old_td date; result uuid;
BEGIN
 IF auth.uid() IS NULL THEN RAISE EXCEPTION 'Authentication required'; END IF;
 IF p_start IS NULL OR NOT EXISTS(SELECT 1 FROM pg_timezone_names WHERE name=p_timezone) THEN RAISE EXCEPTION 'Invalid date or timezone'; END IF;
 td := (now() AT TIME ZONE p_timezone)::date;
 IF p_start < td-366 OR p_start > td+3650 THEN RAISE EXCEPTION 'Start date out of range'; END IF;
 IF p_client_id IS NOT NULL THEN
  SELECT name INTO cname FROM public.clients WHERE id=p_client_id AND owner_id=auth.uid() AND ended_at IS NULL;
  IF NOT FOUND THEN RAISE EXCEPTION 'Client not found or inactive'; END IF;
 END IF;
 IF p_id IS NULL THEN
  INSERT INTO public.fl_task_templates(owner_id,client_id,client_name,title,cadence,weekday,monthday,start_date,next_date,timezone,due_time)
  VALUES(auth.uid(),p_client_id,cname,trim(p_title),p_cadence,p_weekday,p_monthday,p_start,p_start,p_timezone,p_due_time)
  RETURNING id INTO result;
  PERFORM public.fl_task_sync_one(result);
 ELSE
  SELECT * INTO old FROM public.fl_task_templates WHERE id=p_id AND owner_id=auth.uid() AND NOT archived FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Task template not found'; END IF;
  PERFORM public.fl_task_sync_one(p_id);
  old_td := (now() AT TIME ZONE old.timezone)::date;
  -- Edits affect only future dates, even across a timezone change.
  UPDATE public.fl_task_templates SET client_id=p_client_id,client_name=cname,title=trim(p_title),
    cadence=p_cadence,weekday=p_weekday,monthday=p_monthday,start_date=greatest(p_start,td+1,old_td+1),
    next_date=greatest(p_start,td+1,old_td+1),timezone=p_timezone,due_time=p_due_time
  WHERE id=p_id AND owner_id=auth.uid();
  result := p_id;
 END IF;
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.fl_task_save(uuid,uuid,text,text,smallint,smallint,date,text,time) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.fl_task_save(uuid,uuid,text,text,smallint,smallint,date,text,time) TO authenticated;

CREATE OR REPLACE FUNCTION public.fl_task_mode(p_id uuid,p_mode text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
DECLARE r public.fl_task_templates%ROWTYPE; td date;
BEGIN
 IF auth.uid() IS NULL OR p_mode NOT IN ('pause','resume','archive') THEN RAISE EXCEPTION 'Invalid request'; END IF;
 SELECT * INTO r FROM public.fl_task_templates WHERE id=p_id AND owner_id=auth.uid() AND NOT archived FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Task template not found'; END IF;
 IF p_mode='resume' AND r.client_id IS NOT NULL AND NOT EXISTS
  (SELECT 1 FROM public.clients WHERE id=r.client_id AND owner_id=auth.uid() AND ended_at IS NULL) THEN
  RAISE EXCEPTION 'Client inactive';
 END IF;
 PERFORM public.fl_task_sync_one(p_id);
 td := (now() AT TIME ZONE r.timezone)::date;
 IF p_mode='resume' THEN
  UPDATE public.fl_task_templates SET paused=false WHERE id=p_id AND owner_id=auth.uid();
  UPDATE public.fl_task_occurrences SET status='pending' WHERE template_id=p_id AND owner_id=auth.uid() AND due_date=td AND status='skipped' AND r.paused;
 ELSE
  UPDATE public.fl_task_templates SET paused=true,archived=(p_mode='archive') WHERE id=p_id AND owner_id=auth.uid();
  UPDATE public.fl_task_occurrences SET status='skipped' WHERE template_id=p_id AND owner_id=auth.uid() AND due_date=td AND status='pending';
 END IF;
END $$;
REVOKE ALL ON FUNCTION public.fl_task_mode(uuid,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.fl_task_mode(uuid,text) TO authenticated;

CREATE OR REPLACE FUNCTION public.fl_task_status(p_id uuid,p_status text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
 IF auth.uid() IS NULL OR p_status NOT IN ('pending','done','skipped') THEN RAISE EXCEPTION 'Invalid request'; END IF;
 UPDATE public.fl_task_occurrences SET status=p_status,completed_at=CASE WHEN p_status='done' THEN now() ELSE NULL END
  WHERE id=p_id AND owner_id=auth.uid();
 IF NOT FOUND THEN RAISE EXCEPTION 'Task not found'; END IF;
END $$;
REVOKE ALL ON FUNCTION public.fl_task_status(uuid,text) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.fl_task_status(uuid,text) TO authenticated;
COMMIT;
