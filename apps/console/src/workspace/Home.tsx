import { useRef, useState, type ReactNode } from "react";
import Brand from "./Brand";
import Scenario, { Icon } from "./Scenario";
import "./home.css";

const lessons = [
  [
    "layers",
    "Review the evidence",
    "Compare road inspections with radar signals. Water on an image calls for review. Only a verified road can be used.",
  ],
  [
    "route",
    "Reroute the truck",
    "Follow the 80-kit delivery to East hall. If the short road closes, check the detour from the last confirmed position.",
  ],
  [
    "truck",
    "Confirm delivery",
    "Save a receipt in the field, even without a connection. The server updates inventory once when the receipt syncs.",
  ],
] as const;

export default function Home({ children }: { children?: ReactNode }) {
  const [tour, setTour] = useState(false);
  const scene = useRef<HTMLDivElement>(null);
  const access = useRef<HTMLElement>(null);
  const scroll = (
    target: HTMLElement | null,
    block: ScrollLogicalPosition = "start",
  ) =>
    target?.scrollIntoView({
      behavior: matchMedia("(prefers-reduced-motion:reduce)").matches
        ? "instant"
        : "smooth",
      block,
    });
  function preview(active: boolean) {
    setTour(active);
    requestAnimationFrame(() =>
      scroll(active || !children ? scene.current : access.current, "center"),
    );
  }
  function signIn() {
    const node = access.current;
    node?.querySelector("input")?.focus({ preventScroll: true });
    scroll(node, "center");
  }
  return (
    <main className="welcome" id="overview">
      <div className="monsoon" aria-hidden="true" />
      <header className="welcome-nav">
        <a href="#overview" aria-label="FloodWay home">
          <Brand />
        </a>
        <nav aria-label="Explore FloodWay">
          <a href="#overview">Overview</a>
          <a href="#scenario">Scenario</a>
          <a href="#how">How it works</a>
        </nav>
        {children ? (
          <button onClick={signIn}>
            Sign in <Icon name="right" size={16} />
          </button>
        ) : (
          <button onClick={() => preview(true)}>
            Start tour <Icon name="right" size={16} />
          </button>
        )}
      </header>
      <div className="welcome-hero">
        <h1>
          When roads flood,
          <br />
          relief finds <em>a way.</em>
        </h1>
        <p>
          Coordinate supply runs, review road closures and reroute deliveries in
          a flood response exercise set in Kerala.
        </p>
        <div className="welcome-actions">
          <button
            className="explore"
            onClick={() => {
              setTour(false);
              scroll(scene.current, "center");
            }}
          >
            Explore the map{" "}
            <span>
              <Icon name="arrow" size={17} />
            </span>
          </button>
          <button
            className="guide"
            aria-label="Guided tour · Explore a read-only sample"
            onClick={() => preview(true)}
          >
            <Icon name="play" size={16} /> Guided tour
          </button>
        </div>
      </div>
      <div className="scene-wrap" ref={scene} id="scenario">
        <Scenario
          tour={tour}
          onTour={preview}
          authenticatedEntry={!!children}
        />
      </div>
      <section className="method" id="how">
        <p className="mini-cap">How it works</p>
        <h2>One delivery, from request to receipt.</h2>
        <div className="lesson-grid">
          {lessons.map(([icon, title, caption]) => (
            <article key={icon}>
              <Icon name={icon} size={25} />
              <h3>{title}</h3>
              <p>{caption}</p>
            </article>
          ))}
        </div>
      </section>
      {children && (
        <section className="entry-form entry" ref={access} id="signin">
          {children}
        </section>
      )}
      <footer>
        <Brand />
        <span>Training exercise · Simulated data</span>
        <a href="#overview">Back to top ↑</a>
      </footer>
    </main>
  );
}
