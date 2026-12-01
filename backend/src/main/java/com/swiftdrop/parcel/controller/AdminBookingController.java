package com.swiftdrop.parcel.controller;

import com.swiftdrop.booking.dto.response.BookingConfirmationResponse;
import com.swiftdrop.booking.dto.response.FeeEstimateResponse;
import com.swiftdrop.booking.service.BookingService;
import com.swiftdrop.common.api.ApiPaths;
import com.swiftdrop.common.exception.BadRequestException;
import com.swiftdrop.common.security.AuthenticatedUser;
import com.swiftdrop.common.security.Role;
import com.swiftdrop.parcel.dto.request.AdminBookingRequest;
import com.swiftdrop.user.model.AccountStatus;
import com.swiftdrop.user.service.UserService;
import jakarta.validation.Valid;
import java.net.URI;
import java.util.UUID;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.http.ResponseEntity;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/**
 * Admin "Add Parcel": books a delivery for a registered customer. The fee, limits and zones come
 * from the booking module's {@link BookingService}, exactly as for the customer's own booking.
 */
@Slf4j
@RestController
@RequestMapping(ApiPaths.API_V1 + "/admin/parcels")
@PreAuthorize("hasRole('DISPATCHER_ADMIN')")
@RequiredArgsConstructor
public class AdminBookingController {

    static final String NO_SUCH_CUSTOMER = "No active customer account uses this email";

    private final BookingService bookingService;
    private final UserService userService;

    /** The fee for the booking, shown before the admin confirms. Nothing is saved. */
    @PostMapping("/estimate")
    public FeeEstimateResponse estimate(@Valid @RequestBody AdminBookingRequest request) {
        customerId(request.customerEmail());
        return bookingService.estimate(request.booking());
    }

    /** Books the parcel for the customer; it then shows in their My Deliveries. */
    @PostMapping
    public ResponseEntity<BookingConfirmationResponse> book(@Valid @RequestBody AdminBookingRequest request,
                                                            @AuthenticationPrincipal AuthenticatedUser admin) {
        UUID customerId = customerId(request.customerEmail());
        BookingConfirmationResponse confirmation = bookingService.book(request.booking(), customerId);
        log.info("Parcel {} booked by admin {} for customer {}", confirmation.parcelId(), admin.userId(), customerId);
        return ResponseEntity.created(URI.create(ApiPaths.API_V1 + "/admin/parcels/" + confirmation.parcelId()))
                .body(confirmation);
    }

    /** @throws BadRequestException unless the email belongs to an active customer account */
    private UUID customerId(String email) {
        return userService.findAccountByEmail(email)
                .filter(account -> account.role() == Role.CUSTOMER && account.accountStatus() == AccountStatus.ACTIVE)
                .orElseThrow(() -> new BadRequestException(NO_SUCH_CUSTOMER))
                .id();
    }
}
