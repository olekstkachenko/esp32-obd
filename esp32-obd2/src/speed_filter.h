#pragma once
// Pure function only: no Arduino or ELM327 dependencies.

constexpr float MAX_SPEED_KMH = 185.0f;         // Pajero 4 physical cap
constexpr float MAX_SPEED_GAIN_KMH_PER_S = 35.0f;

// Rejects ELM327 glitches: readings out of range, or an impossible jump upwards.
// The allowed gain grows with the time since the last accepted reading, so after a
// lost connection the real speed is accepted instead of being rejected forever.
constexpr bool isPlausibleSpeed(float previous, float next, unsigned long elapsedMs) {
  return next >= 0.0f && next <= MAX_SPEED_KMH &&
         (previous <= 0.0f ||
          next - previous <= MAX_SPEED_GAIN_KMH_PER_S * (elapsedMs > 1000 ? elapsedMs / 1000.0f : 1.0f));
}
