import { Component, type ReactNode } from "react";

// A failed renderer, invalid pack or unavailable lazy chunk must leave the
// authenticated console and the district directory usable.
export default class MapBoundary extends Component<
  { children: ReactNode; fallback: ReactNode },
  { failed: boolean }
> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}
