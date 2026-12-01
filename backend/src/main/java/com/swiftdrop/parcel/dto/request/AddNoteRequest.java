package com.swiftdrop.parcel.dto.request;

import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;

/** A new internal note on a parcel. */
public record AddNoteRequest(@NotBlank @Size(max = 1000) String text) {
}
