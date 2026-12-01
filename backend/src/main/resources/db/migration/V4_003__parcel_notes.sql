-- Member 4 (parcel module).
-- Internal notes that dispatchers/admins add to a parcel (admin Parcels screen, Notes tab).
-- Customers never see them.

CREATE TABLE parcel_notes (
    note_id         UUID        PRIMARY KEY DEFAULT gen_random_uuid(),
    parcel_id       UUID        NOT NULL,
    author_user_id  UUID        NOT NULL,
    note_text       TEXT        NOT NULL,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    CONSTRAINT fk_parcel_notes_parcel
        FOREIGN KEY (parcel_id) REFERENCES parcels (parcel_id) ON DELETE CASCADE,
    CONSTRAINT fk_parcel_notes_author
        FOREIGN KEY (author_user_id) REFERENCES users (user_id),
    CONSTRAINT ck_parcel_notes_text CHECK (length(btrim(note_text)) BETWEEN 1 AND 1000)
);

CREATE INDEX ix_parcel_notes_parcel ON parcel_notes (parcel_id, created_at);
