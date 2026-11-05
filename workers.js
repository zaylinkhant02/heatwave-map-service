"use strict";

self.addEventListener("message", (event) => {
  const message = event.data;
  if (!message || message.type !== "process-weather") {
    return;
  }

  try {
    const payload = JSON.parse(message.responseText);
    const values = payload?.data?.values || payload?.values || payload;
    const rawTemperature = values?.temperature;
    if (
      (typeof rawTemperature !== "number" && typeof rawTemperature !== "string") ||
      String(rawTemperature).trim() === ""
    ) {
      throw new Error("response did not include a valid temperature");
    }

    const temperature = Number(rawTemperature);

    if (!Number.isFinite(temperature)) {
      throw new Error("response did not include a valid temperature");
    }

    self.postMessage({
      type: "result",
      refreshId: message.refreshId,
      cityId: message.cityId,
      temperature,
      color: colorForTemperature(temperature),
      alertLevel: alertLevelForTemperature(temperature),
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

function colorForTemperature(temperature) {
  if (temperature < 25) {
    return "#38bdf8";
  }
  if (temperature < 29) {
    return "#2dd4bf";
  }
  if (temperature < 32) {
    return "#34d399";
  }
  if (temperature < 35) {
    return "#a3e635";
  }
  if (temperature < 37) {
    return "#facc15";
  }
  if (temperature < 39) {
    return "#fb923c";
  }
  if (temperature < 41) {
    return "#f43f5e";
  }
  return "#b91c1c";
}

function alertLevelForTemperature(temperature) {
  if (temperature < 25) {
    return "Low";
  }
  if (temperature < 29) {
    return "Mild";
  }
  if (temperature < 32) {
    return "Moderate";
  }
  if (temperature < 35) {
    return "Elevated";
  }
  if (temperature < 37) {
    return "High";
  }
  if (temperature < 39) {
    return "Very high";
  }
  if (temperature < 41) {
    return "Severe";
  }
  return "Extreme";
}
