// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

// Tolerant of the observed live text ("Ascent Added/Saved Successfully!")
// and the plainer "Ascent Saved Successfully" / "Ascent Added Successfully".
const SUCCESS_RE = /Ascent (?:Added\/Saved|Added|Saved)\s+Successfully/i;

// Whether this ascent-editor document is showing Peakbagger's own save result.
export const saveConfirmed = (doc: Document): boolean =>
    SUCCESS_RE.test(doc.getElementById('SubTitle')?.textContent || '');
