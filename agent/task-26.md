## Core Rules That Make Motion Feel Smooth

• Match duration to scale: Keep micro-interactions (buttons, toggles, icon states) around 150–250 ms, and larger transitions (drawers, modals, screen shifts) closer to 300–500 ms. Under ~100 ms reads like a glitch; over ~500 ms feels sluggish.
• Favor easing and springs: Skip linear curves. Use ease-out for entrances, ease-in for exits, and interruptible spring physics for drag/gesture controls.
• Stick to compositor properties: Animate transform and opacity (and keep layout-thrashing changes to a minimum) to hold 60fps.
• Stagger purposefully: Offset list cards, headlines, or gallery items slightly so the eye tracks hierarchy without waiting on a wall of motion.
• Honor accessibility: Support prefers-reduced-motion and avoid heavy parallax or zoom sweeps that can trigger discomfort.

High-ROI Places to Add It

• Feedback & affordance: Soft hover lifts, press states, and loading skeletons/progress cues that reduce perceived wait times.
• Spatial continuity: Shared-element or modal/drawer transitions that show where content came from.
• Scroll reveals: Subtle fade/translate entrances—used sparingly so long pages stay scannable.
