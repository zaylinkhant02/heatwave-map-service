"use strict";

const HEAT_INDEX_THRESHOLDS_F = [80.06, 89.96, 102.92, 125.06];

self.addEventListener("message", (event) => {
  const message = event.data;
  if (!message) {
    return;
  }

  if (message.type === "process-climatology") {
    try {
      const heatIndexValues = [];
      for (const point of message.points || []) {
        const rawTemperature = point?.temperature;
        const rawHumidity = point?.humidity;
        if (
          (typeof rawTemperature !== "number" && typeof rawTemperature !== "string") ||
          String(rawTemperature).trim() === "" ||
          (typeof rawHumidity !== "number" && typeof rawHumidity !== "string") ||
          String(rawHumidity).trim() === ""
        ) {
          continue;
        }

        const temperature = Number(rawTemperature);
        const humidity = Number(rawHumidity);
        if (
          Number.isFinite(temperature) &&
          Number.isFinite(humidity) &&
          humidity >= 0 &&
          humidity <= 100
        ) {
          const heatIndex = calculateHeatIndex(temperature, humidity);
          if (Number.isFinite(heatIndex)) {
            heatIndexValues.push(heatIndex);
          }
        }
      }

      if (heatIndexValues.length === 0) {
        throw new Error("no valid historical temperature and humidity data");
      }

      heatIndexValues.sort((left, right) => left - right);
      const percentileIndex = Math.ceil(0.9 * heatIndexValues.length) - 1;
      self.postMessage({
        type: "climatology-result",
        requestId: message.requestId,
        cityId: message.cityId,
        percentile: heatIndexValues[percentileIndex],
        sampleCount: heatIndexValues.length,
      });
    } catch (error) {
      self.postMessage({
        type: "climatology-error",
        requestId: message.requestId,
        cityId: message.cityId,
        error: error.message,
      });
    }
    return;
  }

  if (message.type !== "process-weather") {
    return;
  }

  try {
    const payload = JSON.parse(message.responseText);
    const values = payload?.data?.values || payload?.values || payload;
    const rawTemperature = values?.temperature;
    const rawHumidity = values?.humidity;
    if (
      (typeof rawTemperature !== "number" && typeof rawTemperature !== "string") ||
      String(rawTemperature).trim() === ""
    ) {
      throw new Error("response did not include a valid temperature");
    }

    const temperature = Number(rawTemperature);
    const hasHumidity = rawHumidity !== undefined && rawHumidity !== null;
    if (
      hasHumidity &&
      ((typeof rawHumidity !== "number" && typeof rawHumidity !== "string") ||
        String(rawHumidity).trim() === "")
    ) {
      throw new Error("response did not include a valid relative humidity");
    }
    const humidity = hasHumidity ? Number(rawHumidity) : null;

    if (
      !Number.isFinite(temperature) ||
      (humidity !== null &&
        (!Number.isFinite(humidity) || humidity < 0 || humidity > 100))
    ) {
      throw new Error("response did not include valid temperature and relative humidity");
    }

    const heatIndex = humidity === null ? null : calculateHeatIndex(temperature, humidity);
    self.postMessage({
      type: "result",
      refreshId: message.refreshId,
      cityId: message.cityId,
      temperature,
      humidity,
      heatIndex,
      color: heatIndex === null ? "#7b8794" : colorForHeatIndex(heatIndex),
      alertLevel: heatIndex === null ? null : alertLevelForHeatIndex(heatIndex),
      observedAt: payload?.data?.time || null,
    });
  } catch (error) {
    self.postMessage({
      type: "error",
      refreshId: message.refreshId,
      cityId: message.cityId,
      error: error.message,
    });
  }
});

function calculateHeatIndex(temperatureCelsius, humidity) {
  const temperatureFahrenheit = (temperatureCelsius * 9) / 5 + 32;
  if (temperatureFahrenheit < 80) {
    return temperatureFahrenheit;
  }

  const temperatureSquared = temperatureFahrenheit ** 2;
  const humiditySquared = humidity ** 2;
  let heatIndexFahrenheit =
    -42.379 +
    2.04901523 * temperatureFahrenheit +
    10.14333127 * humidity -
    0.22475541 * temperatureFahrenheit * humidity -
    0.00683783 * temperatureSquared -
    0.05481717 * humiditySquared +
    0.00122874 * temperatureSquared * humidity +
    0.00085282 * temperatureFahrenheit * humiditySquared -
    0.00000199 * temperatureSquared * humiditySquared;

  if (humidity < 13 && temperatureFahrenheit >= 80 && temperatureFahrenheit <= 112) {
    heatIndexFahrenheit -=
      ((13 - humidity) / 4) *
      Math.sqrt((17 - Math.abs(temperatureFahrenheit - 95)) / 17);
  } else if (humidity > 85 && temperatureFahrenheit >= 80 && temperatureFahrenheit <= 87) {
    heatIndexFahrenheit +=
      ((humidity - 85) / 10) * ((87 - temperatureFahrenheit) / 5);
  }

  return heatIndexFahrenheit;
}

function colorForHeatIndex(heatIndex) {
  if (heatIndex < HEAT_INDEX_THRESHOLDS_F[0]) {
    return "#38bdf8";
  }
  if (heatIndex < HEAT_INDEX_THRESHOLDS_F[1]) {
    return "#facc15";
  }
  if (heatIndex < HEAT_INDEX_THRESHOLDS_F[2]) {
    return "#fb923c";
  }
  if (heatIndex < HEAT_INDEX_THRESHOLDS_F[3]) {
    return "#f43f5e";
  }
  return "#b91c1c";
}

function alertLevelForHeatIndex(heatIndex) {
  if (heatIndex < HEAT_INDEX_THRESHOLDS_F[0]) {
    return "Low";
  }
  if (heatIndex < HEAT_INDEX_THRESHOLDS_F[1]) {
    return "Caution";
  }
  if (heatIndex < HEAT_INDEX_THRESHOLDS_F[2]) {
    return "Extreme caution";
  }
  if (heatIndex < HEAT_INDEX_THRESHOLDS_F[3]) {
    return "Danger";
  }
  return "Extreme danger";
}
