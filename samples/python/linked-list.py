class ListNode:
    def __init__(self, val):
        self.val = val
        self.next = None


def build(values):
    head = tail = None
    for v in values:
        node = ListNode(v)
        if head is None:
            head = tail = node
        else:
            tail.next = node
            tail = node
    return head


def reverse(head):
    prev = None
    curr = head
    while curr:
        nxt = curr.next
        curr.next = prev
        prev = curr
        curr = nxt
    return prev


head = build([1, 2, 3, 4])
head = reverse(head)

node = head
while node:
    print(node.val, end=" ")
    node = node.next
