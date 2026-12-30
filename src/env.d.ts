/// <reference types="electron-vite/node" />
/// <reference types="vite/client" />

interface Window {
  api: import('./shared/types').Api
}
