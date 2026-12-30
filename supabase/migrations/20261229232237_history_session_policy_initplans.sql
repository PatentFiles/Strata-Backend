-- Actor settings are constant within this authenticated transaction. Evaluate
-- them once, without changing any ownership or administrator authorization.
ALTER POLICY history_session_read ON private.strata_history_session_v1
 USING (owner_user_id = (SELECT nullif(current_setting('strata.history_owner',true),'')::uuid)
 OR (SELECT current_setting('strata.history_admin',true))='true');
ALTER POLICY history_session_insert ON private.strata_history_session_v1
 WITH CHECK (owner_user_id = (SELECT nullif(current_setting('strata.history_owner',true),'')::uuid)
 AND EXISTS (SELECT 1 FROM public.v13_production_account a
   WHERE a.id=execution_account_id AND a.owner_user_id=strata_history_session_v1.owner_user_id));
ALTER POLICY history_session_close ON private.strata_history_session_v1
 USING (owner_user_id = (SELECT nullif(current_setting('strata.history_owner',true),'')::uuid))
 WITH CHECK (owner_user_id = (SELECT nullif(current_setting('strata.history_owner',true),'')::uuid));
