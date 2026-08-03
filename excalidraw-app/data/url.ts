const ALLOWED_LINK_PROTOCOLS = new Set(["http:", "https:"]);
const RELATIVE_LINK_BASE_URL = "https://relative-link.invalid";
const MAX_URL_DECODE_PASSES = 5;
const UNSAFE_URL_CHARACTERS =
  /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\u00A0\u1680\u2000-\u200A\u202F\u205F\u3000]/u;

const getCanonicalUrlForValidation = (link: string): string | null => {
  let candidate = link;

  for (let pass = 0; pass < MAX_URL_DECODE_PASSES; pass++) {
    if (UNSAFE_URL_CHARACTERS.test(candidate)) {
      return null;
    }

    try {
      const decodedCandidate = window.decodeURIComponent(candidate);
      if (decodedCandidate === candidate) {
        return candidate;
      }
      candidate = decodedCandidate;
    } catch {
      return pass === 0 ? null : candidate;
    }
  }

  if (UNSAFE_URL_CHARACTERS.test(candidate)) {
    return null;
  }

  try {
    return window.decodeURIComponent(candidate) === candidate
      ? candidate
      : null;
  } catch {
    return candidate;
  }
};

export const getValidatedLink = (link: string): string | null => {
  const canonicalUrl = getCanonicalUrlForValidation(link);
  if (!canonicalUrl?.trim()) {
    return null;
  }

  try {
    const url = new URL(canonicalUrl, RELATIVE_LINK_BASE_URL);
    return ALLOWED_LINK_PROTOCOLS.has(url.protocol) ? link : null;
  } catch {
    return null;
  }
};

export const getValidatedExternalSceneUrl = (
  encodedUrl: string,
): string | null => {
  try {
    const decodedUrl = window.decodeURIComponent(encodedUrl);
    const canonicalUrl = getCanonicalUrlForValidation(decodedUrl);
    if (!canonicalUrl?.trim()) {
      return null;
    }

    const validationUrl = new URL(canonicalUrl, window.location.href);
    if (!ALLOWED_LINK_PROTOCOLS.has(validationUrl.protocol)) {
      return null;
    }

    return new URL(decodedUrl, window.location.href).href;
  } catch {
    return null;
  }
};

export const preventInvalidLinkOpen = (
  link: string | null,
  event: Pick<Event, "preventDefault">,
): boolean => {
  if (link && getValidatedLink(link)) {
    return false;
  }

  event.preventDefault();
  return true;
};
