-- L11 / L21. Consent generations are separate from MLS generations.

ALTER TABLE e2ee_assistant_consents ADD COLUMN consent_generation TEXT NOT NULL DEFAULT 'legacy';

ALTER TABLE e2ee_assistant_consents ADD COLUMN previous_consent_generation TEXT NOT NULL DEFAULT 'legacy';

DROP TRIGGER IF EXISTS e2ee_assistant_consent_sequence_forward;

CREATE TRIGGER e2ee_assistant_consent_sequence_forward
BEFORE UPDATE ON e2ee_assistant_consents
WHEN NEW.user_id <> OLD.user_id OR NEW.project_id <> OLD.project_id
  OR NOT ((NEW.consent_generation = OLD.consent_generation
    AND NEW.previous_consent_generation = OLD.previous_consent_generation
    AND NEW.sequence > OLD.sequence)
    OR (NEW.consent_generation <> OLD.consent_generation
    AND NEW.previous_consent_generation = OLD.consent_generation
    AND NEW.sequence = 1 AND NEW.allowed = 0))
BEGIN
  SELECT RAISE(ABORT, 'E2EE_ASSISTANT_CONSENT_SEQUENCE');
END;

ALTER TABLE e2ee_live_agent_consents ADD COLUMN consent_generation TEXT NOT NULL DEFAULT 'legacy';

ALTER TABLE e2ee_live_agent_consents ADD COLUMN previous_consent_generation TEXT NOT NULL DEFAULT 'legacy';

DROP TRIGGER IF EXISTS e2ee_live_agent_consent_sequence_forward;

CREATE TRIGGER e2ee_live_agent_consent_sequence_forward
BEFORE UPDATE ON e2ee_live_agent_consents
WHEN NEW.user_id <> OLD.user_id OR NEW.project_id <> OLD.project_id
  OR NOT ((NEW.consent_generation = OLD.consent_generation
    AND NEW.previous_consent_generation = OLD.previous_consent_generation
    AND NEW.sequence > OLD.sequence)
    OR (NEW.consent_generation <> OLD.consent_generation
    AND NEW.previous_consent_generation = OLD.consent_generation
    AND NEW.sequence = 1 AND NEW.allowed = 0))
BEGIN
  SELECT RAISE(ABORT, 'E2EE_LIVE_AGENT_CONSENT_SEQUENCE');
END;
