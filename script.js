"use strict";



const CONFIG = {
  geocodeUrl: "https://geocoding-api.open-meteo.com/v1/search",
  forecastUrl: "https://api.open-meteo.com/v1/forecast",
  storageKey: "skycheck:recent-searches",
  maxRecent: 3,
  timeoutMs: 10000, // covers both API requests together
  countUpMs: 900,
};



const WEATHER_CODES = {
  0: { label: "Clear sky", kind: "clear" },
  1: { label: "Mainly clear", kind: "clear" },
  2: { label: "Partly cloudy", kind: "partly" },
  3: { label: "Overcast", kind: "cloudy" },
  45: { label: "Fog", kind: "fog" },
  48: { label: "Freezing fog", kind: "fog" },
  51: { label: "Light drizzle", kind: "rain" },
  53: { label: "Drizzle", kind: "rain" },
  55: { label: "Heavy drizzle", kind: "rain" },
  56: { label: "Freezing drizzle", kind: "rain" },
  57: { label: "Heavy freezing drizzle", kind: "rain" },
  61: { label: "Light rain", kind: "rain" },
  63: { label: "Rain", kind: "rain" },
  65: { label: "Heavy rain", kind: "rain" },
  66: { label: "Freezing rain", kind: "rain" },
  67: { label: "Heavy freezing rain", kind: "rain" },
  71: { label: "Light snow", kind: "snow" },
  73: { label: "Snow", kind: "snow" },
  75: { label: "Heavy snow", kind: "snow" },
  77: { label: "Snow grains", kind: "snow" },
  80: { label: "Light rain showers", kind: "rain" },
  81: { label: "Rain showers", kind: "rain" },
  82: { label: "Heavy rain showers", kind: "rain" },
  85: { label: "Light snow showers", kind: "snow" },
  86: { label: "Heavy snow showers", kind: "snow" },
  95: { label: "Thunderstorm", kind: "storm" },
  96: { label: "Thunderstorm with hail", kind: "storm" },
  99: { label: "Severe thunderstorm with hail", kind: "storm" },
};

const UNKNOWN_WEATHER = { label: "Conditions unavailable", kind: "cloudy" };

/* 3. DOM references and state -------------------------------------------- */

const root = document.documentElement;

const ui = {
  form: document.getElementById("search-form"),
  input: document.getElementById("city-input"),
  button: document.getElementById("search-btn"),
  recentSection: document.getElementById("recent-section"),
  recentList: document.getElementById("recent-list"),
  loader: document.getElementById("loader"),
  error: document.getElementById("error"),
  errorTitle: document.getElementById("error-title"),
  errorText: document.getElementById("error-text"),
  card: document.getElementById("weather-card"),
  scene: document.getElementById("scene"),
  city: document.getElementById("card-city"),
  region: document.getElementById("card-region"),
  temp: document.getElementById("card-temp"),
  desc: document.getElementById("card-desc"),
  feels: document.getElementById("card-feels"),
  humidity: document.getElementById("card-humidity"),
  wind: document.getElementById("card-wind"),
  announce: document.getElementById("announce"),
};

/** The search currently in flight, so a newer search can cancel an older one. */
let activeSearch = null;
let countFrame = 0;

/* 4. API calls ----------------------------------------------------------- */

/** Error with a `kind` so the UI can show the right message. */
class SearchError extends Error {
  constructor(kind, message) {
    super(message);
    this.name = "SearchError";
    this.kind = kind; // "not-found" | "server"
  }
}

/** Fetch a URL and return parsed JSON, rejecting on non-2xx responses. */
async function fetchJSON(url, signal) {
  const response = await fetch(url, { signal });
  if (!response.ok) {
    throw new SearchError("server", `Request failed with status ${response.status}`);
  }
  return response.json();
}

/** Step 1: turn a city name into a place with coordinates. */
async function getCoordinates(city, signal) {
  const params = new URLSearchParams({
    name: city,
    count: "1",
    language: "en",
    format: "json",
  });
  const data = await fetchJSON(`${CONFIG.geocodeUrl}?${params}`, signal);

  // Open-Meteo leaves "results" out entirely when nothing matches.
  if (!data.results || data.results.length === 0) {
    throw new SearchError("not-found", `No place found for "${city}"`);
  }
  return data.results[0];
}

/** Step 2: get the current conditions for a place. */
async function getWeather(place, signal) {
  const params = new URLSearchParams({
    latitude: place.latitude,
    longitude: place.longitude,
    current:
      "temperature_2m,apparent_temperature,relative_humidity_2m,wind_speed_10m,weather_code,is_day",
    timezone: "auto",
  });
  const data = await fetchJSON(`${CONFIG.forecastUrl}?${params}`, signal);

  if (!data.current) {
    throw new SearchError("server", "Response had no current weather");
  }
  return data.current;
}

/* 5. Error handling ------------------------------------------------------ */

/** Turn any failure into a short title and a fix the user can act on. */
function describeError(err, city, timedOut) {
  if (timedOut) {
    return {
      title: "Request timed out",
      text: "The weather service took too long to respond. Search again.",
    };
  }
  if (err instanceof SearchError && err.kind === "not-found") {
    return {
      title: "City not found",
      text: `No match for “${city}”. Check the spelling or try a larger nearby city.`,
    };
  }
  if (err?.name === "TypeError") {
    // fetch() rejects with TypeError when the network is unreachable.
    return {
      title: "No connection",
      text: "Can’t reach the weather service. Check your internet connection and search again.",
    };
  }
  return {
    title: "Weather unavailable",
    text: "The weather service returned an error. Try again in a moment.",
  };
}

function showError({ title, text }) {
  ui.card.hidden = true;
  ui.errorTitle.textContent = title;
  ui.errorText.textContent = text;
  ui.error.hidden = false;
}

function hideError() {
  ui.error.hidden = true;
}

function setLoading(isLoading) {
  ui.loader.hidden = !isLoading;
  ui.button.disabled = isLoading;
  ui.form.setAttribute("aria-busy", String(isLoading));
}

/* 6. Rendering ----------------------------------------------------------- */

const prefersReducedMotion = () =>
  window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;

const rand = (min, max) => Math.random() * (max - min) + min;

function describeWeather(code) {
  return WEATHER_CODES[code] ?? UNKNOWN_WEATHER;
}

/** Fill the card with a result and play the entrance animation. */
function renderWeather(place, current) {
  const { label, kind } = describeWeather(current.weather_code);
  const isNight = current.is_day === 0;
  const temperature = Math.round(current.temperature_2m);

  // Re-theme the whole page
  root.dataset.weather = kind;
  root.dataset.time = isNight ? "night" : "day";

  ui.city.textContent = place.name;
  ui.region.textContent = [place.admin1, place.country].filter(Boolean).join(", ");
  ui.desc.textContent = label;
  ui.feels.textContent = `${Math.round(current.apparent_temperature)}°`;
  ui.humidity.textContent = `${Math.round(current.relative_humidity_2m)}%`;
  ui.wind.textContent = `${Math.round(current.wind_speed_10m)} km/h`;
  ui.scene.innerHTML = buildScene(kind, isNight);

  ui.announce.textContent = `${place.name}: ${temperature} degrees Celsius, ${label.toLowerCase()}.`;

  // Show the card and restart its entrance animation
  ui.card.hidden = false;
  ui.card.classList.remove("is-entering");
  void ui.card.offsetWidth; // force a reflow so the animation replays
  ui.card.classList.add("is-entering");

  countUp(ui.temp, temperature);
}

/** Animate a number from 0 to its target value. */
function countUp(element, target) {
  cancelAnimationFrame(countFrame);

  if (prefersReducedMotion()) {
    element.textContent = target;
    return;
  }

  const start = performance.now();

  function frame(now) {
    const progress = Math.min((now - start) / CONFIG.countUpMs, 1);
    const eased = 1 - Math.pow(1 - progress, 3); // ease-out cubic
    element.textContent = Math.round(target * eased);
    if (progress < 1) countFrame = requestAnimationFrame(frame);
  }

  element.textContent = 0;
  countFrame = requestAnimationFrame(frame);
}

/* Scene builders: each returns an HTML string of absolutely-positioned
   elements. Randomised values keep every search looking a little different. */

function buildScene(kind, isNight) {
  const hasSky = kind === "clear" || kind === "partly";
  const parts = [];

  if (hasSky && isNight) parts.push(stars(22));
  if (hasSky) parts.push(isNight ? '<div class="moon"></div>' : '<div class="sun"></div>');
  if (kind !== "clear") parts.push(clouds(kind === "partly" ? 2 : 4));
  if (kind === "rain" || kind === "storm") parts.push(particles("drop", kind === "storm" ? 34 : 26));
  if (kind === "snow") parts.push(particles("flake", 28));
  if (kind === "storm") parts.push('<div class="zap"></div><div class="flash"></div>');
  if (kind === "fog") parts.push(fogBands());

  return parts.join("");
}

function stars(count) {
  return Array.from({ length: count }, () => {
    const style = `top:${rand(4, 70).toFixed(0)}%;left:${rand(2, 98).toFixed(0)}%;animation-delay:-${rand(0, 3).toFixed(1)}s`;
    return `<span class="star" style="${style}"></span>`;
  }).join("");
}

function clouds(count) {
  return Array.from({ length: count }, (_, i) => {
    const size = rand(10, 16).toFixed(1);
    const top = (34 + (i * 110) / count + rand(0, 14)).toFixed(0);
    const duration = rand(14, 26);
    const style = [
      `top:${top}px`,
      `left:${rand(0, 65).toFixed(0)}%`,
      `font-size:${size}px`,
      `--dx:${rand(8, 18).toFixed(0)}cqw`,
      `animation-duration:${duration.toFixed(1)}s`,
      `animation-delay:-${rand(0, duration).toFixed(1)}s`,
    ].join(";");
    return `<div class="cloud" style="${style}"></div>`;
  }).join("");
}

function particles(className, count) {
  return Array.from({ length: count }, () => {
    const duration = className === "drop" ? rand(0.55, 0.95) : rand(3.5, 6.5);
    const style = [
      `left:${rand(0, 100).toFixed(1)}%`,
      `animation-duration:${duration.toFixed(2)}s`,
      `animation-delay:-${rand(0, duration).toFixed(2)}s`,
    ].join(";");
    return `<span class="${className}" style="${style}"></span>`;
  }).join("");
}

function fogBands() {
  return [36, 76, 116, 156]
    .map((top) => {
      const duration = rand(7, 12).toFixed(1);
      return `<div class="fog" style="top:${top}px;animation-duration:${duration}s;animation-delay:-${rand(0, 6).toFixed(1)}s"></div>`;
    })
    .join("");
}

/* 7. Recent searches (localStorage) -------------------------------------- */

function getRecent() {
  try {
    const saved = JSON.parse(localStorage.getItem(CONFIG.storageKey));
    return Array.isArray(saved) ? saved.slice(0, CONFIG.maxRecent) : [];
  } catch {
    return []; // storage blocked or data corrupted
  }
}

/** Save a city as the newest search, keep only the last 3, then refresh the list. */
function saveRecent(cityName) {
  const others = getRecent().filter((name) => name.toLowerCase() !== cityName.toLowerCase());
  const updated = [cityName, ...others].slice(0, CONFIG.maxRecent);

  try {
    localStorage.setItem(CONFIG.storageKey, JSON.stringify(updated));
  } catch {
    // Storage full or blocked (private mode). The app still works without it.
  }
  renderRecent();
}

function renderRecent() {
  const recent = getRecent();
  ui.recentList.replaceChildren();
  ui.recentSection.hidden = recent.length === 0;

  for (const name of recent) {
    const item = document.createElement("li");
    const button = document.createElement("button");
    button.type = "button";
    button.className = "recent__item";
    button.textContent = name;
    button.addEventListener("click", () => {
      ui.input.value = name;
      searchCity(name);
    });
    item.append(button);
    ui.recentList.append(item);
  }
}

/* 8. Search flow and events ---------------------------------------------- */

async function searchCity(rawQuery) {
  const city = rawQuery.replace(/\s+/g, " ").trim();

  if (!city) {
    showError({
      title: "Enter a city",
      text: "Type a city name in the search box, then press Search.",
    });
    ui.input.focus();
    return;
  }

  // Cancel any search still running, then track this one
  activeSearch?.controller.abort();
  const search = { controller: new AbortController(), timedOut: false };
  activeSearch = search;

  const timer = setTimeout(() => {
    search.timedOut = true;
    search.controller.abort();
  }, CONFIG.timeoutMs);

  hideError();
  ui.card.hidden = true;
  setLoading(true);

  try {
    const place = await getCoordinates(city, search.controller.signal);
    const current = await getWeather(place, search.controller.signal);

    renderWeather(place, current);
    saveRecent(place.name);
  } catch (err) {
    if (activeSearch !== search) return; // a newer search has taken over
    showError(describeError(err, city, search.timedOut));
    console.error(err);
  } finally {
    clearTimeout(timer);
    if (activeSearch === search) setLoading(false);
  }
}

ui.form.addEventListener("submit", (event) => {
  event.preventDefault();
  searchCity(ui.input.value);
});

renderRecent(); // restore saved searches after a refresh