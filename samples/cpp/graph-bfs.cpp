#include <iostream>
#include <queue>
#include <vector>
using namespace std;

int main() {
    vector<vector<int>> adj = {{1, 2}, {3}, {3, 4}, {5}, {5}, {}};
    vector<int> dist(adj.size(), -1);
    queue<int> q;
    q.push(0);
    dist[0] = 0;
    while (!q.empty()) {
        int node = q.front();
        q.pop();
        for (int nb : adj[node]) {
            if (dist[nb] == -1) {
                dist[nb] = dist[node] + 1;
                q.push(nb);
            }
        }
    }
    cout << "Distance to 5: " << dist[5] << endl;
    return 0;
}
