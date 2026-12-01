package com.swiftdrop.parcel.model;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.GeneratedValue;
import jakarta.persistence.GenerationType;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import java.time.Instant;
import java.util.UUID;
import lombok.Getter;
import lombok.NoArgsConstructor;
import lombok.Setter;
import org.hibernate.annotations.CreationTimestamp;

/** An internal note an admin added to a parcel. Table {@code parcel_notes} (see {@code V4_003}). */
@Entity
@Table(name = "parcel_notes")
@Getter
@Setter
@NoArgsConstructor
public class ParcelNote {

    @Id
    @GeneratedValue(strategy = GenerationType.UUID)
    @Column(name = "note_id", nullable = false, updatable = false)
    private UUID id;

    /** {@code parcels.parcel_id}. */
    @Column(name = "parcel_id", nullable = false, updatable = false)
    private UUID parcelId;

    /** {@code users.user_id} of the admin who wrote it (user module). */
    @Column(name = "author_user_id", nullable = false, updatable = false)
    private UUID authorUserId;

    @Column(name = "note_text", nullable = false, updatable = false)
    private String text;

    @CreationTimestamp
    @Column(name = "created_at", nullable = false, updatable = false)
    private Instant createdAt;
}
