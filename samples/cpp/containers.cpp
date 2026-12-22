#include <iostream>
#include <map>
#include <queue>
#include <set>
#include <stack>
#include <string>
#include <unordered_map>
#include <vector>
using namespace std;

int main() {
    vector<string> words = {"red", "blue", "red", "a much longer word here"};
    map<string, int> counts;
    unordered_map<int, char> letters;
    set<int> sizes;
    stack<int> st;
    queue<string> q;
    for (auto& w : words) {
        counts[w]++;
        sizes.insert(w.size());
        st.push(w.size());
        q.push(w);
        letters[w.size()] = w[0];
    }
    st.pop();
    q.pop();
    vector<vector<int>> grid(2, vector<int>(3, 0));
    grid[1][2] = 7;
    pair<int, double> p = {4, 2.5};
    cout << counts["red"] << " " << p.second << endl;
    return 0;
}
