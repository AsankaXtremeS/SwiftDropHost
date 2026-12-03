package com.swiftdrop.common.security.jwt;

import com.swiftdrop.common.security.AuthenticatedUser;
import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import lombok.extern.slf4j.Slf4j;
import org.springframework.http.HttpHeaders;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.authority.SimpleGrantedAuthority;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.security.web.authentication.WebAuthenticationDetailsSource;
import org.springframework.web.filter.OncePerRequestFilter;

/**
 * Reads {@code Authorization: Bearer <token>} and, if the token is valid and not revoked, puts an
 * {@link AuthenticatedUser} in the SecurityContext. Invalid, revoked or missing tokens are
 * ignored here; the security chain then answers 401 for protected routes.
 *
 * <p>Revocation ({@link AccessTokenRevocations}) means a suspended or deactivated user loses access
 * on their next request, not when their access token expires. If Redis can't be reached the token is
 * accepted (fail open) and the error logged, so a Redis outage doesn't sign everyone out; the token
 * still expires on its own and can't be renewed.
 *
 * <p>Not a {@code @Component} on purpose: it is registered only inside the
 * security filter chain, so it does not also run as a plain servlet filter.
 */
@Slf4j
public class JwtAuthenticationFilter extends OncePerRequestFilter {

    private static final String BEARER_PREFIX = "Bearer ";

    private final JwtService jwtService;
    private final AccessTokenRevocations revocations;

    public JwtAuthenticationFilter(JwtService jwtService, AccessTokenRevocations revocations) {
        this.jwtService = jwtService;
        this.revocations = revocations;
    }

    @Override
    protected void doFilterInternal(HttpServletRequest request, HttpServletResponse response,
                                    FilterChain chain) throws ServletException, IOException {
        String header = request.getHeader(HttpHeaders.AUTHORIZATION);
        if (header != null && header.startsWith(BEARER_PREFIX)
                && SecurityContextHolder.getContext().getAuthentication() == null) {
            jwtService.parseAccessToken(header.substring(BEARER_PREFIX.length()))
                    .filter(token -> !isRevoked(token))
                    .ifPresent(token -> {
                        AuthenticatedUser user = token.user();
                        var authorities = user.roles().stream()
                                .map(role -> new SimpleGrantedAuthority(role.authority()))
                                .toList();
                        var authentication = new UsernamePasswordAuthenticationToken(user, null, authorities);
                        authentication.setDetails(new WebAuthenticationDetailsSource().buildDetails(request));
                        SecurityContextHolder.getContext().setAuthentication(authentication);
                    });
        }
        chain.doFilter(request, response);
    }

    private boolean isRevoked(JwtService.AccessTokenClaims token) {
        try {
            return revocations.isRevoked(token.user().userId(), token.issuedAt());
        } catch (RuntimeException ex) {
            log.warn("Could not check access token revocation; accepting the token", ex);
            return false;
        }
    }
}
