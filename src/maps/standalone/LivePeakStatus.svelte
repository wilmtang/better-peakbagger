<!-- Copyright (C) 2026 wilmtang <wilm.tang@outlook.com> -->
<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<script lang="ts">
    import { PEAKBAGGER_ORIGIN } from '../../peakbagger/peakbagger-origin.ts';
    import type { PeakMapState } from './peak-map-state.ts';

    interface Props {
        readonly status: PeakMapState['liveState'];
        readonly pending: boolean;
        readonly limited: boolean;
        readonly onRetry: (event: MouseEvent) => void;
    }
    const { status, pending, limited, onRetry }: Props = $props();
    const messages = {
        idle: 'Showing bundled peaks.',
        ready: 'Live peaks checked.',
        verify: 'Verify on Peakbagger, then refresh.',
        unavailable: 'Live peaks unavailable.',
        limited: 'Peakbagger is busy.',
    } as const;
</script>

<div class="peak-live">
    <div>
        <a href={PEAKBAGGER_ORIGIN + '/Default.aspx'} target="_blank" rel="noopener noreferrer">Peakbagger</a>
        <div class="peak-live-message">
            <span aria-hidden="true">{messages.verify}</span>
            <span role="status">{pending ? 'Checking for more peaks…' : messages[status]}</span>
        </div>
    </div>
    <button type="button" class="map-button" aria-label="Refresh live peaks" aria-disabled={pending || limited}
        onclick={event => { if (!pending && !limited) onRetry(event); }}>Refresh</button>
</div>
