package com.swiftdrop.common.security.jwt;

import java.time.Duration;
import java.time.Instant;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.stereotype.Component;

/**
 * Per-user cut-off for access tokens already issued. Ending all of a user's sessions (suspension,
 * deactivation, role change, password reset) records the moment it happened; any access token
 * issued before that moment is then refused on every request, instead of staying valid until it
 * expires.
 *
 * <p>Key: {@code swiftdrop:access-revoked:<user id>} → cut-off in epoch seconds. It expires
 * after one access-token lifetime, because by then every token issued before it has expired anyway,
 * so the deny-list stays small.
 */
@Component
public class AccessTokenRevocations {

    private static final String KEY = "swiftdrop:access-revoked:";
    /** Covers clock drift between backend instances. */
    private static final Duration MARGIN = Duration.ofMinutes(1);

    private final StringRedisTemplate redis;
    private final Duration accessTokenLifetime;

    public AccessTokenRevocations(StringRedisTemplate redis, JwtService jwtService) {
        this.redis = redis;
        this.accessTokenLifetime = jwtService.accessTokenLifetime();
    }

    /** Refuses every access token of {@code userId} issued in a second before {@code cutOff}. */
    public void revokeIssuedBefore(String userId, Instant cutOff) {
        redis.opsForValue().set(KEY + userId, Long.toString(cutOff.getEpochSecond()),
                accessTokenLifetime.plus(MARGIN));
    }

    /**
     * True if a token of {@code userId} issued at {@code issuedAt} was issued before the cut-off. JWT
     * {@code iat} has whole-second precision, so a token issued in the same second as the cut-off is
     * still accepted: a session issued right after signing everyone out (e.g. Google claiming an
     * unverified account) must work.
     */
    public boolean isRevoked(String userId, Instant issuedAt) {
        String cutOff = redis.opsForValue().get(KEY + userId);
        return cutOff != null && issuedAt.getEpochSecond() < Long.parseLong(cutOff);
    }
}
