package com.swiftdrop.parcel.controller;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import com.swiftdrop.booking.dto.request.BookingAddressRequest;
import com.swiftdrop.booking.dto.request.BookingRequest;
import com.swiftdrop.booking.dto.response.BookingConfirmationResponse;
import com.swiftdrop.booking.service.BookingService;
import com.swiftdrop.common.exception.BadRequestException;
import com.swiftdrop.common.security.AuthenticatedUser;
import com.swiftdrop.common.security.Role;
import com.swiftdrop.parcel.dto.request.AdminBookingRequest;
import com.swiftdrop.parcel.model.ParcelStatusCode;
import com.swiftdrop.parcel.model.ParcelType;
import com.swiftdrop.user.dto.UserAccount;
import com.swiftdrop.user.model.AccountStatus;
import com.swiftdrop.user.service.UserService;
import java.math.BigDecimal;
import java.time.Instant;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.http.ResponseEntity;
import org.springframework.security.access.prepost.PreAuthorize;

@ExtendWith(MockitoExtension.class)
class AdminBookingControllerTest {

    @Mock private BookingService bookingService;
    @Mock private UserService userService;

    private AdminBookingController controller;
    private final UUID customerId = UUID.randomUUID();
    private final AuthenticatedUser admin = new AuthenticatedUser(UUID.randomUUID().toString(),
            Set.of(Role.DISPATCHER_ADMIN));

    @BeforeEach
    void setUp() {
        controller = new AdminBookingController(bookingService, userService);
    }

    private static BookingRequest booking() {
        BookingAddressRequest address = new BookingAddressRequest("Kamala Silva", "+94771234567", "12 Galle Road",
                null, "Colombo", "Colombo", null);
        return new BookingRequest(address, address, ParcelType.PARCEL, BigDecimal.ONE, null, null, null, null, null);
    }

    private UserAccount account(Role role, AccountStatus status) {
        return new UserAccount(customerId, "Ayesha Khan", "ayesha@example.com", "hash", null, role, status, true);
    }

    @Test
    void onlyDispatcherAdminsMayUseIt() {
        assertThat(AdminBookingController.class.getAnnotation(PreAuthorize.class).value())
                .isEqualTo("hasRole('DISPATCHER_ADMIN')");
    }

    @Test
    void booksTheParcelForTheCustomerWithThatEmail() {
        BookingRequest booking = booking();
        UUID parcelId = UUID.randomUUID();
        when(userService.findAccountByEmail("ayesha@example.com"))
                .thenReturn(Optional.of(account(Role.CUSTOMER, AccountStatus.ACTIVE)));
        when(bookingService.book(booking, customerId)).thenReturn(new BookingConfirmationResponse(parcelId,
                "SD7KQ2MX9TRB4H", ParcelStatusCode.CREATED, new BigDecimal("450.00"), "LKR", Instant.now()));

        ResponseEntity<BookingConfirmationResponse> response =
                controller.book(new AdminBookingRequest("ayesha@example.com", booking), admin);

        assertThat(response.getStatusCode().value()).isEqualTo(201);
        assertThat(response.getHeaders().getLocation()).hasToString("/api/v1/admin/parcels/" + parcelId);
        assertThat(response.getBody().trackingNumber()).isEqualTo("SD7KQ2MX9TRB4H");
    }

    @Test
    void estimateChecksTheCustomerFirst() {
        BookingRequest booking = booking();
        when(userService.findAccountByEmail("ayesha@example.com"))
                .thenReturn(Optional.of(account(Role.CUSTOMER, AccountStatus.ACTIVE)));

        controller.estimate(new AdminBookingRequest("ayesha@example.com", booking));

        verify(bookingService).estimate(booking);
    }

    @Test
    void refusesAnUnknownEmail() {
        when(userService.findAccountByEmail("nobody@example.com")).thenReturn(Optional.empty());

        assertThatThrownBy(() -> controller.book(new AdminBookingRequest("nobody@example.com", booking()), admin))
                .isInstanceOf(BadRequestException.class)
                .hasMessage(AdminBookingController.NO_SUCH_CUSTOMER);
        verifyNoInteractions(bookingService);
    }

    @Test
    void refusesAccountsThatAreNotActiveCustomers() {
        when(userService.findAccountByEmail("merchant@example.com"))
                .thenReturn(Optional.of(account(Role.MERCHANT, AccountStatus.ACTIVE)));
        when(userService.findAccountByEmail("blocked@example.com"))
                .thenReturn(Optional.of(account(Role.CUSTOMER, AccountStatus.DEACTIVATED)));

        assertThatThrownBy(() -> controller.estimate(new AdminBookingRequest("merchant@example.com", booking())))
                .isInstanceOf(BadRequestException.class);
        assertThatThrownBy(() -> controller.estimate(new AdminBookingRequest("blocked@example.com", booking())))
                .isInstanceOf(BadRequestException.class);
        verifyNoInteractions(bookingService);
    }
}
