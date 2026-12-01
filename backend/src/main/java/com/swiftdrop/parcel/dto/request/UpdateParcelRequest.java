package com.swiftdrop.parcel.dto.request;

import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;

/**
 * Changes to a parcel that hasn't been picked up yet. Addresses, weight and size are not here: they
 * decide the fee, so changing them means a new booking.
 *
 * @param contentDescription   optional; blank clears it
 * @param deliveryInstructions optional; blank clears it
 */
public record UpdateParcelRequest(
        @NotBlank @Size(max = 120) String recipientName,
        @NotBlank @Size(max = 25) @Pattern(regexp = "^\\+?[0-9 ()-]{7,25}$", message = "must be a valid phone number")
                String recipientPhone,
        @Size(max = 500) String contentDescription,
        @Size(max = 500) String deliveryInstructions) {
}
