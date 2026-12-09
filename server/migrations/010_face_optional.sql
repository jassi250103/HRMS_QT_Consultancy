-- ------------------------------------------------- face verification becomes a policy switch

/* Attendance location stays mandatory, but a deployed browser frequently cannot produce a
   face descriptor (camera permissions, model download, HTTPS/device quirks). When that
   happens the whole attendance module is unusable, so the admin chooses per deployment. */
ALTER TABLE policy ADD COLUMN IF NOT EXISTS face_required boolean NOT NULL DEFAULT false;

COMMENT ON COLUMN policy.face_required IS 'When true a self attendance mark also requires a matching face capture; location is required either way';
