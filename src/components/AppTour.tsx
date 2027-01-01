import { useCallback, useEffect, useRef } from 'react';
import { driver, type DriveStep } from 'driver.js';
import 'driver.js/dist/driver.css';
import './AppTour.css';

const key = 'Mogbot.tour.v1';
export function AppTour() {
  const active = useRef<ReturnType<typeof driver> | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const start = useCallback(() => {
    if (active.current?.isActive()) return;
    const nav = button.current?.closest('aside')?.querySelector('.mode-toggle-row');
    const steps: DriveStep[] = [
      {
        popover: {
          title: 'Welcome to Mogbot',
          description:
            'Here’s where to find your projects, work with agents and track tasks. You can leave this tour at any time.',
        },
      },
      {
        element: nav ?? button.current!,
        popover: {
          title: 'Projects and Agents',
          description:
            'Open Projects to work in a folder. Switch to Agents to give a teammate a task or ask it to find a decision in an earlier chat.',
          side: 'right',
        },
      },
      {
        element: '.workspace-sidebar-scroll',
        popover: {
          title: 'Pick up where you left off',
          description: 'Select a project or conversation here. Use ⌘K to search for actions.',
          side: 'right',
        },
      },
      {
        element: document.querySelector('[data-tour="kanvas"]') ?? undefined,
        popover: {
          title: 'Track work in Kanvas',
          description:
            'Open a project and choose Kanvas in its toolbar. Graph shows dependencies, Board organizes tasks by status and List shows what’s ready or waiting on you.',
        },
      },
      {
        element: button.current!,
        popover: {
          title: 'Replay any time',
          description: 'Choose Take a tour in this sidebar whenever you need a refresher.',
          side: 'right',
        },
      },
    ];
    active.current = driver({
      steps,
      showProgress: true,
      allowClose: true,
      stagePadding: 6,
      stageRadius: 10,
      popoverClass: 'mog-tour',
      doneBtnText: 'Get started',
      nextBtnText: 'Next',
      prevBtnText: 'Back',
      onDestroyed: () => {
        active.current = null;
        button.current?.focus();
      },
    });
    active.current.drive();
    try {
      localStorage.setItem(key, 'seen');
    } catch {
      /* Replay still works without storage. */
    }
  }, []);
  useEffect(() => {
    let timer: number;
    function offer() {
      try {
        if (localStorage.getItem(key)) return;
      } catch {
        return;
      }
      if (
        button.current?.getClientRects().length &&
        !document.querySelector('dialog[open], [aria-modal="true"]') &&
        !document.activeElement?.matches('input,textarea,[contenteditable=true]')
      )
        start();
      else timer = window.setTimeout(offer, 2000);
    }
    timer = window.setTimeout(offer, 1400);
    return () => {
      clearTimeout(timer);
      active.current?.destroy();
    };
  }, [start]);
  return (
    <button ref={button} className="tour-start" onClick={start}>
      <span aria-hidden="true">?</span> Take a tour
    </button>
  );
}
