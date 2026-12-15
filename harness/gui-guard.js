// Browser guard injected via Playwright --init-script for glassbox-discovery-v5.
// 1. Blocks raw API pages (/fhir/, /api/, /dicom-web/, /ins/, /agent-native/).
// 2. Blocks any top-level page missing ?branch=<expected>.
// Browser requests are tagged by the Playwright context (extraHTTPHeaders), not here.
(() => {
  const BLOCKED_PREFIXES = ['/fhir/', '/api/', '/dicom-web/', '/ins/', '/agent-native/'];
  try {
    const u = new URL(window.location.href);
    const p = u.pathname || '/';
    if (BLOCKED_PREFIXES.some((pre) => p.startsWith(pre))) {
      document.documentElement.innerHTML =
        '<h1>BLOCKED BY HARNESS (Hard rule 2)</h1><p>Raw API URLs are forbidden in the browser: ' + p + '</p>';
      window.stop();
      return;
    }
    if (window.top === window.self && u.hostname === 'localhost') {
      const b = u.searchParams.get('branch');
      if (!b || b === 'main') {
        document.documentElement.innerHTML =
          '<h1>BLOCKED BY HARNESS (Practice Copy Required)</h1><p>Every page must carry ?branch=&lt;your-practice-branch&gt;. Never use main.</p>';
        window.stop();
        return;
      }
    }
  } catch {}

})();
