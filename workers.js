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
  if (temperature < 35) {
    return "#7b8794";
  }
  if (temperature < 38) {
    return "#facc15";
  }
  if (temperature <= 40) {
    return "#fb923c";
  }
  return "#ef4444";
}
