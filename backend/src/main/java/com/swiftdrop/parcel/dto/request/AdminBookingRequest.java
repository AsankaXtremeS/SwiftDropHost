package com.swiftdrop.parcel.dto.request;

import com.swiftdrop.booking.dto.request.BookingRequest;
import jakarta.validation.Valid;
import jakarta.validation.constraints.Email;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Size;

/**
 * A delivery an admin books for a customer (for example one who phoned in). The booking details are
 * the same as on the customer's Book a Delivery screen.
 *
 * @param customerEmail email of the registered, active customer the parcel belongs to
 */
public record AdminBookingRequest(
        @NotBlank @Email @Size(max = 255) String customerEmail,
        @NotNull @Valid BookingRequest booking) {
}
