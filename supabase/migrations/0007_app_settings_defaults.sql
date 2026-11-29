-- =============================================================================
-- 0007 — Réglages par défaut (modifiables ensuite par l'admin, jamais codés en dur)
--
-- ⚠ Valeurs marquées « À CONFIRMER » : le PDF source n'était pas disponible pour IA-1.
--   Elles sont des PLACEHOLDERS sûrs ; voir QUESTIONS_OUVERTES.md.
-- =============================================================================
insert into public.app_settings (key, value, description) values
  ('trial_days',                        '0'::jsonb,
     'Jours d''essai gratuit. 0 = aucun essai (par défaut).'),
  ('grace_days',                        '3'::jsonb,
     'Jours de grâce après un impayé avant coupure du bot.'),
  ('free_service_messages_per_month',   '1000'::jsonb,
     'À CONFIRMER : messages de service inclus par bot et par mois avant alerte de coût.'),
  ('alert_thresholds',                  '{"usage_percent": [80, 100]}'::jsonb,
     'À CONFIRMER : seuils (en %) qui déclenchent une alerte admin sur l''usage.'),
  ('zernio_unit_cost_xaf',              '0'::jsonb,
     'À CONFIRMER : coût unitaire Zernio en FCFA pour le calcul de marge.'),
  ('meta_unit_cost_xaf',                '0'::jsonb,
     'À CONFIRMER : coût unitaire d''un message modèle Meta en FCFA.'),
  ('fapshi_fee_percent',                '3'::jsonb,
     'Frais Fapshi en % du paiement.'),
  ('default_partner_commission_percent','0'::jsonb,
     'À CONFIRMER : commission par défaut des partenaires (%).')
on conflict (key) do nothing;
