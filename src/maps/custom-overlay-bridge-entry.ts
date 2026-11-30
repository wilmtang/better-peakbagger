// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later
import { installCustomOverlayBridge } from './custom-overlay-bridge.ts';

if (typeof window !== 'undefined') installCustomOverlayBridge();
