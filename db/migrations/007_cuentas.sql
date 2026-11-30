-- Cuentas: sesiones que se pueden cerrar (session_version), código de recuperación del dueño y fecha del último cambio de PIN.
BEGIN;
ALTER TABLE users
  ADD COLUMN session_version integer NOT NULL DEFAULT 0,
  ADD COLUMN recovery_hash text,
  ADD COLUMN pin_changed_at timestamptz;
COMMIT;
