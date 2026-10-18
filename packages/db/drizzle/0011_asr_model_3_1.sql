-- Hand-written, and data only: saved 百炼 speech settings move from qwen-audio-3.0-asr-flash to
-- qwen-audio-3.1-asr-flash, the one model 百炼's speech slots now offer.
--
-- The model name is stored with each person's settings, so changing the offered model alone would
-- leave every saved slot on 3.0 (and its test would say the model is missing). Only 百炼 speech
-- slots still on exactly 3.0 change; keys, other providers, the notes slot and any other model
-- name are not touched.
UPDATE `provider_settings`
SET `model` = 'qwen-audio-3.1-asr-flash'
WHERE `provider` = 'dashscope'
  AND `slot` IN ('asr_primary', 'asr_backup')
  AND `model` = 'qwen-audio-3.0-asr-flash';
