"""Writes examples/links/ from examples/architecture/: the same library, with members and lending each in a repository
of its own, joined by a connecting document that names them by release (coordinating document 0.3.0). Members lists
the fields its public event publishes (EventModel 6.2.0), lending states what it expects from members (6.2.0
`expects`), and a member who joins at the reading room, which
lends nothing, is accepted and recorded nowhere (a `then` listing no events). The checker's test builds a git
repository for each, tagged, and checks the connecting document through the map in installation.systems.json.

    python scripts/make-links-example.py      (from schema/)
"""
import copy
import json
import os

HERE = os.path.dirname(os.path.abspath(__file__))
SRC = os.path.join(HERE, '..', 'examples', 'architecture')
OUT = os.path.join(HERE, '..', 'examples', 'links')


def load(name):
    with open(os.path.join(SRC, name), encoding='utf-8') as f:
        return json.load(f)


def write(rel, doc):
    path = os.path.join(OUT, rel)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, 'w', encoding='utf-8', newline='\n') as f:
        json.dump(doc, f, indent=2, ensure_ascii=False)
        f.write('\n')


members = load('members.eventmodel.json')
members['eventModelingSchemaVersion'] = '6.2.0'
members['description'] = ('One system of the connecting document examples/links/links.architecture.json, in a '
                          'repository of its own (released as v1.0.0): members and their joining. Its public '
                          'event lists the fields it publishes, so what leaves it is said here, by members alone: '
                          'the id and the branch, never the email.')
members['events']['member-joined']['public']['fields'] = ['memberId', 'branchId']

lending = load('lending.eventmodel.json')
lending['eventModelingSchemaVersion'] = '6.2.0'
lending['description'] = ('One system of the connecting document examples/links/links.architecture.json, in a '
                          'repository of its own (released as v1.0.0): borrowers and loans. It states what it relies '
                          "on from members in expects, and keeps no personal data: a borrower is registered from "
                          "members' member-joined, by id and branch only.")
lending['expects'] = {
    'library-members': {
        'writtenAgainst': 'v1.0.0',
        'description': 'Someone who joins becomes a borrower at their branch.',
        'events': [{
            'event': 'member-joined', 'version': 1,
            'fields': [{'name': 'memberId', 'type': 'string'}, {'name': 'branchId', 'type': 'string'}],
        }],
    },
}
for s in lending['slices']:
    if s['id'] != 'register':
        continue
    s['outcomes'] = [
        {'eventIds': [],
         'when': [{'all': [{'command': 'branchId', 'equals': 'reading-room'}]}],
         'description': 'The reading room lends nothing: a member who joins there is accepted, and nothing is '
                        'recorded (not refused: every member who joins is sent, and lending decides).'},
        {'eventIds': ['borrower-registered']},
    ]
    s['scenarios'] = [
        {'id': 'a-member-becomes-a-borrower', 'name': 'A member who joins at a lending branch becomes a borrower',
         'kind': 'stateChange', 'given': [],
         'when': {'commandId': 'register-borrower', 'data': {'borrowerId': 'm-1', 'branchId': 'north'}},
         'then': {'events': [{'eventId': 'borrower-registered',
                              'data': {'borrowerId': 'm-1', 'branchId': 'north'}}]}},
        {'id': 'the-reading-room-lends-nothing',
         'name': 'A member who joins at the reading room is accepted, and nothing is recorded',
         'kind': 'stateChange', 'given': [],
         'when': {'commandId': 'register-borrower', 'data': {'borrowerId': 'm-2', 'branchId': 'reading-room'}},
         'then': {'events': []}},
    ]

library = load('library.architecture.json')
edges = {e['id']: e for e in library['edges']}
links = {
    '$schema': library['$schema'],
    'architectureSchemaVersion': '0.3.0',
    'id': 'library-links',
    'name': 'Library: members and lending, each in its own repository',
    'description': ('A worked example of 0.3.0: two systems named by release, never by where their repositories '
                    'are (installation.systems.json is the installation\'s own map). Lending states the event it '
                    'relies on; the check holds the edge to it and it to members\' released document.'),
    'systems': {
        'members': {'name': 'Members', 'release': {'system': 'library-members', 'tag': 'v1.0.0'}},
        'lending': {'name': 'Lending', 'release': {'system': 'library-lending', 'tag': 'v1.0.0'}},
    },
    'edges': [copy.deepcopy(edges[i]) for i in ('join', 'member-becomes-borrower', 'overdue-reminder')],
    'flows': [f for f in library['flows'] if f['id'] == 'joining'],
}
installation = {
    'description': ("The installation's own map: where each system's repository is checked out, relative to this "
                    'file, and its document\'s path there. Another installation keeps its own.'),
    'systems': {
        'library-members': {'checkout': 'members', 'document': 'members.eventmodel.json'},
        'library-lending': {'checkout': 'lending', 'document': 'lending.eventmodel.json'},
    },
}

write('members/members.eventmodel.json', members)
write('lending/lending.eventmodel.json', lending)
write('links.architecture.json', links)
write('installation.systems.json', installation)
print('wrote', OUT)
