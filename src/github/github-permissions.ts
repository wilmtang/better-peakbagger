// Copyright (C) 2026 wilmtang <wilm.tang@outlook.com>
// SPDX-License-Identifier: AGPL-3.0-or-later

export const GITHUB_ORIGINS = ['https://github.com/*', 'https://api.github.com/*'];

export interface GithubPermissionApi {
    permissions?: { contains?: (details: { origins: string[] }) => Promise<boolean> };
}

export const hasGithubPermission = async (extensionApi: GithubPermissionApi | null | undefined): Promise<boolean> => {
    const permissions = extensionApi?.permissions;
    if (!permissions?.contains) return false;
    try { return !!(await permissions.contains({ origins: GITHUB_ORIGINS })); }
    catch { return false; }
};
