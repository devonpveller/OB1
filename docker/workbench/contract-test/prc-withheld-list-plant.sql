-- prc-withheld-list-plant.sql - the slot 665 lab's plant (run-private-report-claims-withheld-list-lab.ps1), in the shape slot 390
-- left the data (570 reverted: the link's foreign key on, no guards). psql -v a=<sub A> -v b=<sub B> -v c=<sub C> -v r=<random> -f.
-- Never against a live database: it writes lab rows and the lab table public.lab_prcwl (the key names prc-withheld-list-unit.sql reads).
--   ideas: ia, ia2 (A's), ib, ib2 (B's), ic (C's; C has no private report)
--   s  - two owners: A's report on ia and B's report on ib both link it (570 withholds it: several owners)
--   s2 - two owners on OTHER ideas: A's report on ia2 and B's report on ib2 link it
--   n  - no valid owner: a report of ia owned by NULL and one owned by 'operator' (570 withholds it)
--   k  - one owner: A's report on ia alone links it (570 moves it to A's store)
--   d  - a SHARED claim nobody's report links (stays shared; the control for "unlinked")
-- Each claim's confidence is set to a known value, so the lab can tell the archived claim's confidence from a marker.
SELECT set_config('lab.a', :'a', false) AS a, set_config('lab.b', :'b', false) AS b, set_config('lab.c', :'c', false) AS c, set_config('lab.r', :'r', false) AS r;
CREATE TABLE IF NOT EXISTS public.lab_prcwl (k TEXT PRIMARY KEY, v TEXT NOT NULL);
DO $$
DECLARE
    v_a TEXT := current_setting('lab.a');
    v_b TEXT := current_setting('lab.b');
    v_c TEXT := current_setting('lab.c');
    v_r TEXT := current_setting('lab.r');
    w   TEXT := 'prcwl' || current_setting('lab.r');
    ia UUID; ia2 UUID; ib UUID; ib2 UUID; ic UUID;
    th UUID; s1 UUID; ra UUID; ra2 UUID; rb UUID; rb2 UUID; rn UUID; ro UUID;
    s UUID; s2 UUID; n UUID; kk UUID; d UUID;
BEGIN
    INSERT INTO public.ideas (title) VALUES ('prcwl idea A ' || v_r) RETURNING id INTO ia;
    INSERT INTO public.ideas (title) VALUES ('prcwl idea A2 ' || v_r) RETURNING id INTO ia2;
    INSERT INTO public.ideas (title) VALUES ('prcwl idea B ' || v_r) RETURNING id INTO ib;
    INSERT INTO public.ideas (title) VALUES ('prcwl idea B2 ' || v_r) RETURNING id INTO ib2;
    INSERT INTO public.ideas (title) VALUES ('prcwl idea C ' || v_r) RETURNING id INTO ic;
    INSERT INTO public.threads (name, description, status) VALUES ('Shared thread ' || v_r, 'a shared thread', 'active') RETURNING id INTO th;
    INSERT INTO public.sources (title, content, content_type, url)
    VALUES ('Shared source ' || v_r, repeat('shared page text ', 4), 'web_article', 'https://example.org/prc-withheld-list-' || v_r) RETURNING id INTO s1;
    INSERT INTO public.research_private_reports (research_key, owner_sub, idea_id, title, content) VALUES ('rk-prcwl-a-' || v_r, v_a, ia, 'a private report', 'the private report body') RETURNING id INTO ra;
    INSERT INTO public.research_private_reports (research_key, owner_sub, idea_id, title, content) VALUES ('rk-prcwl-a2-' || v_r, v_a, ia2, 'a private report', 'the private report body') RETURNING id INTO ra2;
    INSERT INTO public.research_private_reports (research_key, owner_sub, idea_id, title, content) VALUES ('rk-prcwl-b-' || v_r, v_b, ib, 'a private report', 'the private report body') RETURNING id INTO rb;
    INSERT INTO public.research_private_reports (research_key, owner_sub, idea_id, title, content) VALUES ('rk-prcwl-b2-' || v_r, v_b, ib2, 'a private report', 'the private report body') RETURNING id INTO rb2;
    INSERT INTO public.research_private_reports (research_key, owner_sub, idea_id, title, content) VALUES ('rk-prcwl-n-' || v_r, NULL, ia, 'a private report', 'the private report body') RETURNING id INTO rn;
    INSERT INTO public.research_private_reports (research_key, owner_sub, idea_id, title, content) VALUES ('rk-prcwl-o-' || v_r, 'operator', ia, 'a private report', 'the private report body') RETURNING id INTO ro;
    SELECT f.id INTO s  FROM public.find_or_create_claim('The ' || w || ' delta result appeared in both private reports alike.', th, NULL) f;
    SELECT f.id INTO s2 FROM public.find_or_create_claim('The ' || w || ' sigma result was recorded by both private reports too.', th, NULL) f;
    SELECT f.id INTO n  FROM public.find_or_create_claim('The ' || w || ' ownerless result came from an idea that is gone now.', th, NULL) f;
    SELECT f.id INTO kk FROM public.find_or_create_claim('The ' || w || ' alpha result reproduced in twelve trials across two labs.', th, NULL) f;
    SELECT f.id INTO d  FROM public.find_or_create_claim('Zebra migration in the northern plains was observed by the shared run ' || w || '.', th, NULL) f;
    PERFORM public.link_claim_to_source(s, s1, 'states', 1.0);
    PERFORM public.link_claim_to_source(s2, s1, 'states', 1.0);
    PERFORM public.link_claim_to_source(n, s1, 'states', 1.0);
    PERFORM public.link_claim_to_source(kk, s1, 'states', 1.0);
    PERFORM public.link_claim_to_source(d, s1, 'states', 1.0);
    UPDATE public.claims SET confidence = 0.62 WHERE id = s;
    UPDATE public.claims SET confidence = 0.71 WHERE id = s2;
    UPDATE public.claims SET confidence = 0.55 WHERE id = n;
    UPDATE public.claims SET confidence = 0.83 WHERE id = kk;
    INSERT INTO public.research_private_report_claims (report_id, claim_id)
    VALUES (ra, s), (rb, s), (ra2, s2), (rb2, s2), (rn, n), (ro, n), (ra, kk);
    INSERT INTO public.lab_prcwl (k, v) VALUES
        ('a', v_a), ('b', v_b), ('c', v_c), ('ia', ia), ('ia2', ia2), ('ib', ib), ('ib2', ib2), ('ic', ic),
        ('s', s), ('s2', s2), ('n', n), ('k', kk), ('d', d), ('r', gen_random_uuid())
    ON CONFLICT (k) DO UPDATE SET v = EXCLUDED.v;
END $$;
SELECT 'planted=' || (SELECT count(*) FROM public.lab_prcwl)
       || ' links=' || (SELECT count(*) FROM public.research_private_report_claims)
       || ' claims=' || (SELECT count(*) FROM public.claims WHERE id::text IN (SELECT v FROM public.lab_prcwl WHERE k IN ('s', 's2', 'n', 'k', 'd'))) AS line;
