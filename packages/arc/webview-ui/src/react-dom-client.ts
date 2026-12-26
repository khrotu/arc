import { render } from "preact";
type Root = { render: (vnode: unknown) => void };
export function createRoot(container: Element | DocumentFragment): Root {
  return {
    render: (vnode: unknown) => render(vnode as never, container as HTMLElement),
  };
}