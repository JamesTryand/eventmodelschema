"""Writes examples/reach/: six systems of a small shop, in two connecting documents, for how far a check reaches
(coordinating document 0.3.0; docs/design-notes.md, "A connecting document is a view").

    orders -> payments -> warehouse -> delivery                  (A -> B -> C -> D)
                                    -> invoicing -> ledger       (C -> E -> F)

The ledger is two steps to the side of delivery, so a complete check of delivery reaches it only by following links
again and again. upstream.architecture.json holds the first two links, downstream.architecture.json the rest; the
installation's
map (installation.systems.json) lists both views. Every system is named by path, and each public event lists the
fields it publishes (EventModel 6.2.0). The checker's test (scripts/reach-check.test.js) breaks one link at a time
and holds each reach to refusing exactly what it should see.

    python scripts/make-reach-example.py      (from schema/)
"""
import json
import os

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, '..', 'examples', 'reach')
EM = 'https://raw.githubusercontent.com/jamestryand/eventmodelschema/main/schema/eventmodeling.schema.json'
ARCH = 'https://raw.githubusercontent.com/jamestryand/eventmodelschema/main/schema/architecture.schema.json'


def write(name, doc):
    with open(os.path.join(OUT, name), 'w', encoding='utf-8', newline='\n') as f:
        json.dump(doc, f, indent=2, ensure_ascii=False)
        f.write('\n')


def field(name, kind='string', **more):
    out = {'name': name, 'type': kind}
    out.update(more)
    return out


def system(key, name, description, command, event, screen=None):
    """One system: a command (started from a screen, or else sent by another system) and the event it records."""
    cname, cfields, cpublic = command
    ename, efields, epublished = event
    aggregate = key
    doc = {
        '$schema': EM,
        'eventModelingSchemaVersion': '6.2.0',
        'id': 'shop-' + key,
        'name': 'Shop: ' + name,
        'description': description,
        'swimlanes': [{'id': key, 'name': name, 'kind': 'system'}],
        'events': {
            ename: {
                'name': ename.replace('-', ' ').capitalize(),
                'swimlaneId': key,
                'aggregate': aggregate,
                'fields': efields,
            },
        },
        'commands': {
            cname: {
                'name': cname.replace('-', ' ').capitalize(),
                'aggregate': aggregate,
                'fields': cfields,
            },
        },
        'slices': [{
            'id': cname,
            'name': cname.replace('-', ' ').capitalize(),
            'pattern': 'stateChange',
            'swimlaneId': key,
            'status': 'created',
            'commandId': cname,
            'eventIds': [ename],
            'scenarios': [],
        }],
    }
    if epublished:
        doc['events'][ename]['public'] = {'version': 1, 'fields': epublished}
    if cpublic:
        doc['commands'][cname]['public'] = {'version': 1}
    if screen:
        doc['screens'] = {screen: {'name': screen.replace('-', ' ').capitalize()}}
        doc['slices'][0]['screenId'] = screen
    return doc


systems = {
    'orders': system(
        'orders', 'Orders', 'A: someone places an order. It publishes the order and its total, never the day it was '
        'placed.',
        ('place-order', [field('orderId', idAttribute=True), field('total', 'integer'), field('placedOn', 'date')],
         False),
        ('order-placed', [field('orderId', idAttribute=True), field('total', 'integer'), field('placedOn', 'date')],
         ['orderId', 'total']),
        screen='checkout'),
    'payments': system(
        'payments', 'Payments', 'B: takes the payment for an order, sent by orders.',
        ('take-payment', [field('orderId'), field('amount', 'integer')], True),
        ('payment-taken', [field('orderId', idAttribute=True), field('amount', 'integer')], ['orderId', 'amount'])),
    'warehouse': system(
        'warehouse', 'Warehouse', 'C: picks a paid order, sent by payments; delivery and invoicing both use what it '
        'picked.',
        ('pick-order', [field('orderId')], True),
        ('order-picked', [field('orderId', idAttribute=True), field('parcels', 'integer')], ['orderId', 'parcels'])),
    'delivery': system(
        'delivery', 'Delivery', 'D: books a delivery for what the warehouse picked.',
        ('book-delivery', [field('orderId'), field('parcels', 'integer')], True),
        ('delivery-booked', [field('orderId', idAttribute=True), field('parcels', 'integer')], None)),
    'invoicing': system(
        'invoicing', 'Invoicing', 'E: raises an invoice for what the warehouse picked; fed from the warehouse, like '
        'delivery, but not connected to it directly.',
        ('raise-invoice', [field('orderId')], True),
        ('invoice-raised', [field('orderId', idAttribute=True)], ['orderId'])),
    'ledger': system(
        'ledger', 'Ledger', 'F: records each invoice; two steps to the side of delivery.',
        ('record-invoice', [field('orderId')], True),
        ('invoice-recorded', [field('orderId', idAttribute=True)], None)),
}


def ref(key):
    return {'name': systems[key]['name'].split(': ')[1], 'document': {'path': key + '.eventmodel.json'}}


def link(eid, sender, event, receiver, command, fields, given, then):
    return {
        'id': eid, 'kind': 'internal',
        'from': {'system': sender, 'event': event, 'version': 1},
        'to': {'system': receiver, 'command': command},
        'targetId': 'orderId', 'fields': fields,
        'examples': [{'name': eid.replace('-', ' '), 'given': given, 'then': {'targetId': 'o-1', 'fields': then}}],
    }


upstream = {
    '$schema': ARCH,
    'architectureSchemaVersion': '0.3.0',
    'id': 'shop-upstream',
    'name': 'Shop: paying for an order',
    'description': 'One view of the shop: orders to payments to the warehouse. The other links are in '
                   'downstream.architecture.json; the installation lists both.',
    'systems': {k: ref(k) for k in ('orders', 'payments', 'warehouse')},
    'edges': [
        link('order-pays', 'orders', 'order-placed', 'payments', 'take-payment',
             {'orderId': 'orderId', 'amount': 'total'},
             {'orderId': 'o-1', 'total': 1200, 'placedOn': '2026-11-25'}, {'orderId': 'o-1', 'amount': 1200}),
        link('payment-picks', 'payments', 'payment-taken', 'warehouse', 'pick-order', {'orderId': 'orderId'},
             {'orderId': 'o-1', 'amount': 1200}, {'orderId': 'o-1'}),
    ],
    'flows': [{'id': 'paying', 'name': 'Paying for an order', 'edges': ['order-pays', 'payment-picks']}],
}
downstream = {
    '$schema': ARCH,
    'architectureSchemaVersion': '0.3.0',
    'id': 'shop-downstream',
    'name': 'Shop: after the warehouse',
    'description': 'Another view of the shop: what the warehouse picked goes to delivery and to invoicing, and each '
                   'invoice to the ledger.',
    'systems': {k: ref(k) for k in ('warehouse', 'delivery', 'invoicing', 'ledger')},
    'edges': [
        link('picked-delivers', 'warehouse', 'order-picked', 'delivery', 'book-delivery',
             {'orderId': 'orderId', 'parcels': 'parcels'}, {'orderId': 'o-1', 'parcels': 2},
             {'orderId': 'o-1', 'parcels': 2}),
        link('picked-invoices', 'warehouse', 'order-picked', 'invoicing', 'raise-invoice', {'orderId': 'orderId'},
             {'orderId': 'o-1', 'parcels': 2}, {'orderId': 'o-1'}),
        link('invoice-records', 'invoicing', 'invoice-raised', 'ledger', 'record-invoice', {'orderId': 'orderId'},
             {'orderId': 'o-1'}, {'orderId': 'o-1'}),
    ],
}
installation = {
    'description': "The installation's own map: the views it holds, relative to this file. Every system here is "
                   'named by path, so no repository is listed.',
    'views': ['upstream.architecture.json', 'downstream.architecture.json'],
    'systems': {},
}

os.makedirs(OUT, exist_ok=True)
for key, doc in systems.items():
    write(key + '.eventmodel.json', doc)
write('upstream.architecture.json', upstream)
write('downstream.architecture.json', downstream)
write('installation.systems.json', installation)
print('wrote', OUT)
