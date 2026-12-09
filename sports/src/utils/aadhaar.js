// Aadhaar helpers: keep raw digits in state, show "XXXX XXXX XXXX" in the input.
export const stripAadhaar = (val) => (val || '').replace(/[^0-9]/g, '').slice(0, 12);

export const formatAadhaar = (val) => stripAadhaar(val).replace(/(\d{4})(?=\d)/g, '$1 ');

// For fields that accept either an Aadhaar number or a username:
// digits/spaces only -> treat as Aadhaar (raw digits stored), otherwise leave untouched.
export const isAadhaarLike = (val) => /^[\d\s]*$/.test(val || '');
