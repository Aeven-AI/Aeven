import { Outlet, createRootRoute, createRoute, createRouter } from '@tanstack/react-router'
import { Home } from '@/pages/home'

// Routes are declared in code with createRoute: add each page here and to routeTree.
const rootRoute = createRootRoute({ component: () => <Outlet /> })

const homeRoute = createRoute({ getParentRoute: () => rootRoute, path: '/', component: Home })

const routeTree = rootRoute.addChildren([homeRoute])

export const router = createRouter({ routeTree })

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router
  }
}
