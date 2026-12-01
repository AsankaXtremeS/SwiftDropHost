package com.swiftdrop.parcel.repository;

import com.swiftdrop.parcel.model.ParcelNote;
import java.util.List;
import java.util.UUID;
import org.springframework.data.jpa.repository.JpaRepository;

public interface ParcelNoteRepository extends JpaRepository<ParcelNote, UUID> {

    List<ParcelNote> findByParcelIdOrderByCreatedAtAsc(UUID parcelId);
}
