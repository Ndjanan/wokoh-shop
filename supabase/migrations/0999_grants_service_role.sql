-- Correctif : les tables créées après 0005 (ex. whatsapp_conversation_links, business_notifications...)
-- n'avaient pas de GRANT pour service_role => « permission denied for table ... » côté API.
-- Idempotent : peut être relancé sans risque.
grant usage on schema public to service_role;
grant all on all tables in schema public to service_role;
grant all on all sequences in schema public to service_role;
grant execute on all functions in schema public to service_role;

-- Pour les futures tables créées par les migrations.
alter default privileges in schema public grant all on tables to service_role;
alter default privileges in schema public grant all on sequences to service_role;
alter default privileges in schema public grant execute on functions to service_role;
