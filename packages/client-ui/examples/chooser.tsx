import { useState } from 'react'
import { SearchChoiceDialog, SearchChoiceOption } from '@agentmux/client-ui/widgets/search-choice'
import '@agentmux/client-ui/input/styles.css'
import '@agentmux/client-ui/styles/semantic-icons.css'
import '@agentmux/client-ui/widgets/search-choice/styles.css'

const destinations = [
  { id: 'research', name: 'Research notes', context: 'Product discovery' },
  { id: 'review', name: 'Review notes', context: 'Release feedback' },
  { id: 'operations', name: 'Operations', context: 'Team handbook' },
]

export default function SearchChoiceExample() {
  const [selected, setSelected] = useState('')
  return <main>
    <h1>Move a note</h1>
    <p>Choose the notebook where the note should appear.</p>
    <SearchChoiceDialog label="Choose a notebook" searchLabel="Find notebooks" clearLabel="Clear notebook search"
      trigger={<button type="button" id="choose-notebook">Choose notebook</button>}>
      {(query, choose) => {
        const results = destinations.filter(item => (item.name + ' ' + item.context).toLowerCase().includes(query))
        return results.length ? results.map(item => <SearchChoiceOption key={item.id} onClick={() => choose(() => setSelected(item.name))}>
          <span>{item.name}<small>{item.context}</small></span>
        </SearchChoiceOption>) : <p className="search-choice__hint" role="status">No notebooks match this search.</p>
      }}
    </SearchChoiceDialog>
    <output>{selected || 'Choose a destination'}</output>
  </main>
}
