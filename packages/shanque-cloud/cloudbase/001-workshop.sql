BEGIN;
CREATE TABLE public.sq_slots_v1 (
  owner_id text NOT NULL, game text NOT NULL, slot text NOT NULL,
  rev integer NOT NULL DEFAULT 1, payload jsonb NOT NULL,
  stamp timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(owner_id,game,slot)
);
ALTER TABLE public.sq_slots_v1 ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.sq_slots_v1 FROM PUBLIC, anon, authenticated;
CREATE FUNCTION public.sq_play_v1(g text, player text, op text, k text, v jsonb, expected integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $sq$
DECLARE
  uid text := auth.uid();
  result jsonb;
  n integer;
BEGIN
  IF uid IS NULL OR uid = '' OR player IS DISTINCT FROM uid THEN
    RETURN '{"status":401}';
  END IF;
  IF g IS NULL OR g NOT IN ('chronicles_the_seventh_sunrise','g_4f8845c74f0744c9b55448b885b38930') OR k IS NULL THEN
    RETURN '{"status":400}';
  END IF;
  IF op IN ('load','save') AND k IN ('main','workshop-name','profile') THEN
    IF k='profile' THEN g:='workshop'; END IF;
    IF op='load' THEN
      SELECT jsonb_build_object('revision',rev,'data',payload,'updatedAt',floor(extract(epoch FROM stamp)*1000))
      INTO result FROM public.sq_slots_v1 WHERE owner_id=uid AND game=g AND slot=k;
      RETURN coalesce(result,'{"revision":0,"data":null,"updatedAt":0}'::jsonb);
    END IF;
    IF jsonb_typeof(v) IS DISTINCT FROM 'object' OR octet_length(v::text)>524288 THEN RETURN '{"status":413}'; END IF;
    IF k<>'main' AND (jsonb_typeof(v->'alias') IS DISTINCT FROM 'string' OR length(v->>'alias')>24 OR (v->>'alias') ~ '[<>@[:cntrl:]]') THEN RETURN '{"status":400}'; END IF;
    IF expected=0 THEN
      INSERT INTO public.sq_slots_v1(owner_id,game,slot,payload) VALUES(uid,g,k,v) ON CONFLICT DO NOTHING RETURNING rev INTO n;
    ELSE
      UPDATE public.sq_slots_v1 SET payload=v,rev=rev+1,stamp=now() WHERE owner_id=uid AND game=g AND slot=k AND rev=expected RETURNING rev INTO n;
    END IF;
    IF n IS NULL THEN RETURN '{"status":409}'; END IF;
    RETURN jsonb_build_object('revision',n,'updatedAt',floor(extract(epoch FROM now())*1000));
  END IF;
  IF op='checkin' THEN
    INSERT INTO public.sq_slots_v1 AS s(owner_id,game,slot,payload)
    VALUES(uid,g,'daily',to_jsonb((now() AT TIME ZONE 'Asia/Shanghai')::date))
    ON CONFLICT(owner_id,game,slot) DO UPDATE SET rev=s.rev+1,payload=excluded.payload,stamp=now()
    WHERE s.payload<>excluded.payload RETURNING rev INTO n;
    SELECT jsonb_build_object('days',rev,'claimed',n IS NOT NULL) INTO result FROM public.sq_slots_v1 WHERE owner_id=uid AND game=g AND slot='daily';
    RETURN result;
  END IF;
  IF op IN ('submit','top') AND k IN ('wealth','harvest') AND g='g_4f8845c74f0744c9b55448b885b38930' THEN
    IF op='submit' THEN
      IF jsonb_typeof(v) IS DISTINCT FROM 'number' OR v::text !~ '^[0-9]{1,10}$' THEN RETURN '{"status":400}'; END IF;
      INSERT INTO public.sq_slots_v1 AS s(owner_id,game,slot,payload) VALUES(uid,g,k,v)
      ON CONFLICT(owner_id,game,slot) DO UPDATE SET payload=v,stamp=now() WHERE s.payload<v;
    END IF;
    WITH ranked AS (
      SELECT owner_id, payload,rank() OVER (ORDER BY payload DESC) AS place FROM public.sq_slots_v1 WHERE game=g AND slot=k
    ), chosen AS (
      SELECT * FROM ranked WHERE op='top' OR owner_id=uid ORDER BY place,owner_id LIMIT 20
    )
    SELECT jsonb_agg(jsonb_build_object('rank',c.place,'score',c.payload,'mine',c.owner_id=uid,'avatar','🐦',
      'nickname',coalesce(nullif(a.payload->>'alias',''),nullif(p.payload->>'alias',''),'玩家')) ORDER BY c.place,c.owner_id)
    INTO result FROM chosen c
    LEFT JOIN public.sq_slots_v1 a ON a.owner_id=c.owner_id AND a.game=g AND a.slot='workshop-name'
    LEFT JOIN public.sq_slots_v1 p ON p.owner_id=c.owner_id AND p.game='workshop' AND p.slot='profile';
    RETURN jsonb_build_object('rows',coalesce(result,'[]'::jsonb));
  END IF;
  RETURN '{"status":400}';
END;
$sq$;
REVOKE ALL ON FUNCTION public.sq_play_v1(text,text,text,text,jsonb,integer) FROM PUBLIC,anon;
GRANT EXECUTE ON FUNCTION public.sq_play_v1(text,text,text,text,jsonb,integer) TO authenticated;
COMMIT;