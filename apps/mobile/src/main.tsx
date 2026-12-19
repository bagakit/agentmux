import { createRoot } from 'react-dom/client'
import { mobileClient } from './mobile-client'

const root = document.getElementById('root')
if (!root) throw new Error('Mobile root is missing')
createRoot(root).render(mobileClient())
