<!-- Copyright (C) 2026 wilmtang <wilm.tang@outlook.com> -->
<!-- SPDX-License-Identifier: AGPL-3.0-or-later -->
<script lang="ts">
    interface Props { pending: boolean; failed: boolean; onEnable: (event: MouseEvent) => void; onDismiss: () => void; }
    const { pending, failed, onEnable, onDismiss }: Props = $props();
    const id = $props.id();
    function open(dialog: HTMLDialogElement) {
        dialog.showModal();
        dialog.querySelector('button')?.focus();
        return () => { dialog.close(); };
    }
    function cancel(event: Event) {
        event.preventDefault();
        if (!pending) onDismiss();
    }
</script>

<dialog class="map-consent" aria-labelledby={id} aria-describedby={id + '-summary'} oncancel={cancel} {@attach open}>
    <h2 id={id}>Turn on 3D maps?</h2>
    <p id={id + '-summary'}>Better Peakbagger sends tile coordinates for the area you view to Mapterhorn for elevation. Your base map and enabled overlays use their own providers.</p>
    <p>You can turn off 3D maps in Better Peakbagger Settings.</p>
    <a href="https://mapterhorn.com/privacy-policy/" target="_blank" rel="noopener noreferrer">Mapterhorn privacy notice</a>
    <div class="map-consent-actions">
        <button type="button" class="panel-button" aria-disabled={pending} onclick={() => { if (!pending) onDismiss(); }}>Cancel</button>
        <button type="button" class="panel-button primary" aria-disabled={pending} onclick={onEnable}>Enable and open 3D</button>
    </div>
    <p class="map-consent-status" role="status">{pending ? 'Enabling 3D maps…' : failed ? 'Couldn’t enable 3D maps. Try again.' : ''}</p>
</dialog>
