#pragma once
// =========================================================================
// ⛽ Fuel flow estimation (petrol) from whatever sensors the ECU reports.
// Pure functions only: no Arduino or ELM327 dependencies.
// =========================================================================
#include <stdint.h>

#ifndef ENGINE_DISPLACEMENT_L
#define ENGINE_DISPLACEMENT_L 3.0f // Pajero Wagon 4, 3.0 V6 petrol
#endif

// Volumetric efficiency for the MAP method. Only a starting point:
// the server corrects the remaining error from real refuels.
#ifndef ENGINE_VE
#define ENGINE_VE 0.80f
#endif

// Ordered from least to most accurate
enum FuelSource : uint8_t { FUEL_MODEL = 0, FUEL_LOAD, FUEL_MAP, FUEL_MAF };

constexpr const char* fuelSourceName(FuelSource s) {
  return s == FUEL_MAF ? "maf" : s == FUEL_MAP ? "map" : s == FUEL_LOAD ? "load" : "model";
}

// --- Supported PID bitmask (reply to 0100): PID 0x01 is the top bit, 0x20 the lowest ---
constexpr bool pidInMask(uint32_t mask, uint8_t pid) {
  return ((mask >> (32 - pid)) & 1u) != 0;
}

// The transmission ECU may answer 0100 as well. Only the engine ECU reports
// both coolant temperature (05) and RPM (0C), so other masks are rejected.
constexpr bool isEngineEcuMask(uint32_t mask) {
  return pidInMask(mask, 0x05) && pidInMask(mask, 0x0C);
}

constexpr FuelSource pickFuelSource(uint32_t mask) {
  return pidInMask(mask, 0x10) ? FUEL_MAF
       : pidInMask(mask, 0x0B) ? FUEL_MAP
       : pidInMask(mask, 0x04) ? FUEL_LOAD
       : FUEL_MODEL;
}

// --- Air mass flow, g/s ---
// Speed-density: a 4-stroke engine fills its displacement once per 2 revolutions
constexpr float airFromMap(float rpm, float mapKpa, float iatC) {
  return rpm / 120.0f * ENGINE_DISPLACEMENT_L * ENGINE_VE * mapKpa * 28.97f / (8.314f * (iatC + 273.15f));
}

// Calculated load is relative to the full cylinder charge (air 1.184 g/l at 25 °C)
constexpr float airFromLoad(float rpm, float loadPct) {
  return loadPct / 100.0f * rpm / 120.0f * ENGINE_DISPLACEMENT_L * 1.184f;
}

// --- Petrol: AFR 14.7, density 745 g/l. trimPct is the sum of short + long fuel trims ---
constexpr float fuelFromAir(float airGs, float trimPct) {
  return airGs * 3600.0f / (14.7f * 745.0f) * (1.0f + trimPct / 100.0f);
}

// Fallback without air sensors: RPM and speed only
constexpr float fuelFromModel(float rpm, float speed) {
  return speed <= 3.0f
    ? rpm / 700.0f * 1.4f
    : rpm / 2000.0f * 6.5f + (speed / 100.0f) * (speed / 100.0f) * 4.5f + 1.2f;
}
