<!-- Copyright (C) 2026 wilmtang <wilm.tang@outlook.com> -->
<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<script lang="ts">
    import PlanningCard from './PlanningCard.svelte';
    import type { PeakMapCards } from './peak-map-cards.ts';
    import type { PlanningCardHost } from '../../ui/planning-card-host.ts';

    interface Props {
        readonly cards: PeakMapCards;
        readonly location: { kind: 'summit'; subject: PlanningCardHost['subject'] } |
            { kind: 'point'; subject: PlanningCardHost['subject'] & { elevation: null } };
        readonly active: boolean;
        readonly expanded?: boolean;
        readonly onToggle?: (expanded: boolean) => void;
    }
    const { cards, location, active, expanded, onToggle }: Props = $props();
</script>

<PlanningCard {cards} kind={location.kind === 'point' ? 'point' : 'weather'} subject={location.subject}
    title={location.kind === 'point' ? 'Location weather' : 'Summit weather'}
    description={location.kind === 'summit' ? 'Forecast and recent conditions' : undefined}
    {active} {expanded} {onToggle} />
