// Keep this allowlist aligned with push_security.valid_endpoint in the migration.
// Full-string patterns constrain both the provider and its push delivery route.
const endpoints = [
  /^https:\/\/fcm\.googleapis\.com\/fcm\/send\/[A-Za-z0-9_~.:-]+$/,
  /^https:\/\/updates\.push\.services\.mozilla\.com\/wpush\/v[12]\/[A-Za-z0-9_~-]+$/,
  /^https:\/\/web\.push\.apple\.com\/(?:3\/device\/)?[A-Za-z0-9_~-]+$/,
  /^https:\/\/wns[0-9]+-[a-z0-9]+\.notify\.windows\.com\/w\/\?token=(?:[A-Za-z0-9_~.+=/-]|%[A-Fa-f0-9]{2})+$/,
];

export function isSupportedPushEndpoint(endpoint) {
  return typeof endpoint === "string" && endpoint.length >= 24 && endpoint.length <= 2048
    && !/[\s]|\/\.{1,2}$/.test(endpoint) && endpoints.some(pattern => pattern.test(endpoint));
}
