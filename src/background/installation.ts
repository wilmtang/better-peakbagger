// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

type ManagementApi = { getSelf?: () => Promise<{ installType?: string } | undefined> } | undefined;

// Only the worker can tell an unpacked or temporary installation apart. No answer
// changes nothing: a new record counts as a store installation, which honors each
// experimental feature's switch.
export const readInstallation = async (management: ManagementApi): Promise<{ developmentInstall?: boolean }> => {
    try {
        const self = await management?.getSelf?.();
        return self ? { developmentInstall: self.installType === 'development' } : {};
    } catch { return {}; }
};
