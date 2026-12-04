import React, { useState, useCallback, useRef, useEffect } from 'react';
import { userAPI, eventAPI } from '../utils/api';
import { getCurrentUserTemple } from '../utils/templeUtils';

// Custom debounce hook
const useDebounce = (callback, delay) => {
    const timeoutRef = useRef(null);

    return useCallback((...args) => {
        if (timeoutRef.current) {
            clearTimeout(timeoutRef.current);
        }

        timeoutRef.current = setTimeout(() => {
            callback(...args);
        }, delay);
    }, [callback, delay]);
};

const CollapsibleList = ({ title, children }) => {
    const [open, setOpen] = useState(false);
    return (
        <div className="mb-6 border rounded shadow">
            <button
                className="w-full text-left px-4 py-3 bg-[#F0F0F0] hover:bg-[#E0E0E0] font-semibold text-lg rounded-t focus:outline-none flex justify-between items-center text-[#2A2A2A]"
                onClick={() => setOpen((prev) => !prev)}
            >
                {title}
                <span>{open ? '-' : '+'}</span>
            </button>
            {open && <div className="p-1 bg-white rounded-b">{children}</div>}
        </div>
    );
};

const TeamEvents = () => {
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState(null);
    const [success, setSuccess] = useState(null);
    const [userProfile, setUserProfile] = useState(null);
    const [events, setEvents] = useState([]);
    const [registeredTeams, setRegisteredTeams] = useState([]);
    
    // Modal states
    const [showModal, setShowModal] = useState(false);
    const [modalType, setModalType] = useState('error'); // 'success', 'error', 'info', 'confirm'
    const [modalTitle, setModalTitle] = useState('');
    const [modalMessage, setModalMessage] = useState('');
    const [pendingDeleteTeamId, setPendingDeleteTeamId] = useState(null);

    // Fetch registered teams for current year
    const fetchRegisteredTeams = async () => {
        try {
            const currentYear = new Date().getFullYear();
            const teamsResponse = await eventAPI.getTempleTeams({ year: currentYear });
            const currentYearTeams = Array.isArray(teamsResponse)
                ? teamsResponse.filter(team => {
                    const teamYear = team.year ? Number(team.year) : (team.created_at ? new Date(team.created_at).getFullYear() : null);
                    return teamYear === currentYear;
                })
                : [];
            setRegisteredTeams(currentYearTeams);
            return currentYearTeams;
        } catch (err) {
            console.error('Error fetching registered teams:', err);
            return [];
        }
    };

    // Fetch user profile, events, and registered teams on component mount
    useEffect(() => {
        const fetchData = async () => {
            try {
                // Fetch user profile
                const profileResponse = await userAPI.getProfile();
                setUserProfile(profileResponse);

                // Fetch team events
                const eventsResponse = await eventAPI.getTeamEvents();
                setEvents(eventsResponse);

                // Fetch registered teams for current year
                await fetchRegisteredTeams();
            } catch (error) {
                console.error('Error fetching data:', error);
                setError('Failed to fetch data');
            }
        };

        fetchData();
    }, []);

    // Modal helper functions
    const showErrorModal = (title, message) => {
        setModalType('error');
        setModalTitle(title);
        setModalMessage(message);
        setShowModal(true);
    };

    const showSuccessModal = (title, message) => {
        setModalType('success');
        setModalTitle(title);
        setModalMessage(message);
        setShowModal(true);
        
        // Auto-close success modal after 3 seconds
        setTimeout(() => {
            closeModal();
        }, 3000);
    };

    const showConfirmModal = (title, message) => {
        setModalType('confirm');
        setModalTitle(title);
        setModalMessage(message);
        setShowModal(true);
    };

    const closeModal = () => {
        setShowModal(false);
        setModalTitle('');
        setModalMessage('');
        setPendingDeleteTeamId(null);
    };

    const handleSubmit = async (eventName, gender, players, registrationId = null) => {
        try {
            setLoading(true);
            setError(null);
            setSuccess(null);


            // Require all player fields to be filled
            const allFieldsFilled = players.every(player => player.name && player.aadharNumber && player.profileId);
            if (!allFieldsFilled) {
                showErrorModal('Validation Error', 'Please fill in all player fields before submitting.');
                setLoading(false);
                return;
            }

            // Filter out empty player entries (should not be needed, but keep for safety)
            const validPlayers = players.filter(player => player.name && player.profileId);

            if (validPlayers.length === 0) {
                showErrorModal('Validation Error', 'Please add at least one player');
                setLoading(false);
                return;
            }

            if (!userProfile) {
                showErrorModal('Error', 'User profile not found. Please refresh the page.');
                setLoading(false);
                return;
            }

            // Get event ID based on event name and gender
            const eventId = getEventId(eventName, gender);
            if (!eventId) {
                showErrorModal('Error', 'Invalid event');
                setLoading(false);
                return;
            }

            if (registrationId) {
                // Update existing team
                const response = await eventAPI.updateTeam(registrationId, {
                    member_user_ids: validPlayers.map(player => player.profileId)
                });
                showSuccessModal('Success', 'Team updated successfully!');
            } else {
                // Register new team for the current year
                const currentYear = new Date().getFullYear();
                const response = await eventAPI.registerTeam({
                    temple_id: userProfile.temple_id,
                    event_id: eventId,
                    year: currentYear,
                    member_user_ids: validPlayers.map(player => player.profileId)
                });
                showSuccessModal('Success', 'Team registered successfully!');
            }
            
            // Refresh registered teams for current year
            await fetchRegisteredTeams();
        } catch (err) {
            showErrorModal('Error', err.message || 'Error processing team');
        } finally {
            setLoading(false);
        }
    };

    const getEventId = (eventName, gender) => {
        // Find the event in the fetched events array
        const event = events.find(e => {
            const eventTypeName = e.event_type?.name?.toLowerCase();
            const searchName = eventName.toLowerCase();
            
            // More flexible matching for different naming conventions
            const matches = 
                eventTypeName === searchName ||
                eventTypeName === searchName.replace('-', ' ') ||
                eventTypeName === searchName.replace(' ', '-') ||
                eventTypeName === searchName.replace('of', 'of ') ||
                eventTypeName === searchName.replace('4x100', '100 x 4') ||
                eventTypeName === searchName.replace('100 x 4', '4x100');
            
            // Handle gender matching - ALL gender events should match MIXED gender events
            const genderMatches = e.gender === gender || (gender === 'ALL' && e.gender === 'MIXED');
            
            return matches && genderMatches;
        });
        
        return event?.id;
    };

    const getEventName = (eventId) => {
        const event = events.find(e => e.id === eventId);
        return event?.event_type?.name || 'Unknown Event';
    };

    // Helper function to get registered teams for an event (strictly current year)
    const getRegisteredTeams = (eventName, gender) => {
        const eventId = getEventId(eventName, gender);
        const currentYear = new Date().getFullYear();
        return registeredTeams.filter(team => {
            if (team.event_id !== eventId) return false;
            const teamYear = team.year ? Number(team.year) : (team.created_at ? new Date(team.created_at).getFullYear() : null);
            return teamYear === currentYear;
        });
    };

    // Helper function to get registered team for an event (for backward compatibility)
    const getRegisteredTeam = (eventName, gender) => {
        const teams = getRegisteredTeams(eventName, gender);
        return teams.length > 0 ? teams[0] : null;
    };

    // Get count of ACCEPTED teams for an event in current year
    const getAcceptedTeamsCount = (eventName, gender) => {
        const eventId = getEventId(eventName, gender);
        const currentYear = new Date().getFullYear();
        return registeredTeams.filter(team => {
            if (team.event_id !== eventId || team.status !== 'ACCEPTED') return false;
            const teamYear = team.year ? Number(team.year) : (team.created_at ? new Date(team.created_at).getFullYear() : null);
            return teamYear === currentYear;
        }).length;
    };

    // Handler for deleting a team
    // Opens the confirmation modal; the actual delete runs in confirmDeleteTeam
    const handleDeleteTeam = (teamId) => {
        setPendingDeleteTeamId(teamId);
        showConfirmModal('Delete Team', 'Are you sure you want to delete this team registration? This action cannot be undone.');
    };

    const confirmDeleteTeam = async () => {
        const teamId = pendingDeleteTeamId;
        closeModal();
        if (!teamId) return;

        try {
            setLoading(true);
            await eventAPI.deleteTeam(teamId);
            showSuccessModal('Success', 'Team deleted successfully!');
            
            // Refresh registered teams for current year
            await fetchRegisteredTeams();
        } catch (err) {
            showErrorModal('Error', err.message || 'Failed to delete team');
        } finally {
            setLoading(false);
        }
    };

    // Handler for accepting a PENDING team
    const handleAcceptTeam = async (teamId) => {
        try {
            setLoading(true);
            await eventAPI.acceptTeam(teamId);
            showSuccessModal('Success', 'Team accepted successfully!');
            
            // Refresh registered teams for current year
            await fetchRegisteredTeams();
        } catch (err) {
            showErrorModal('Error', err.message || 'Failed to accept team');
        } finally {
            setLoading(false);
        }
    };

    const TeamForm = ({ eventName, playerCount, gender, buttonColor }) => {
        const registeredTeams = getRegisteredTeams(eventName, gender);
        const isEditing = registeredTeams.length > 0;
        const isMixedGender = gender === 'ALL';
        const acceptedTeamsCount = getAcceptedTeamsCount(eventName, gender);
        const canAcceptMore = isMixedGender && acceptedTeamsCount < 3;
        
        // Initialize players with empty array
        const initialPlayers = Array(playerCount).fill({ name: '', aadharNumber: '', profileId: '' });

        const [players, setPlayers] = useState(initialPlayers);
        const [loadingPlayers, setLoadingPlayers] = useState(Array(playerCount).fill(false));
        const [errors, setErrors] = useState(Array(playerCount).fill(null));
        const [editMode, setEditMode] = useState(false);
        const [editingTeamId, setEditingTeamId] = useState(null);
        const [suggestions, setSuggestions] = useState([]);
        const [showSuggestions, setShowSuggestions] = useState(Array(playerCount).fill(false));
        const [loadingSuggestions, setLoadingSuggestions] = useState(false);
        const [activeSuggestionIndex, setActiveSuggestionIndex] = useState(-1);

        // Initialize form state when component mounts, playerCount changes, or registeredTeams changes
        useEffect(() => {
            if (registeredTeams.length > 0 && !isMixedGender) {
                // For single gender events, load the first team in edit mode
                const firstTeam = registeredTeams[0];
                const teamPlayers = Array(playerCount).fill({ name: '', aadharNumber: '', profileId: '' }).map((_, index) => {
                    const member = firstTeam.members[index];
                    return member ? {
                        name: `${member.first_name} ${member.last_name || ''}`.trim(),
                        aadharNumber: member.aadhar_number || '',
                        profileId: member.id
                    } : { name: '', aadharNumber: '', profileId: '' };
                });
                setPlayers(teamPlayers);
                setEditMode(true);
                setEditingTeamId(firstTeam.id);
            } else {
                // Reset to empty form for new registration or mixed gender events
                setPlayers(Array(playerCount).fill({ name: '', aadharNumber: '', profileId: '' }));
                setEditMode(false);
                setEditingTeamId(null);
            }
            // Reset suggestions state
            setShowSuggestions(Array(playerCount).fill(false));
            setSuggestions([]);
            setActiveSuggestionIndex(-1);
        }, [playerCount, registeredTeams.length, isMixedGender]);

        // Close suggestions when clicking outside
        useEffect(() => {
            const handleClickOutside = (event) => {
                if (!event.target.closest('.suggestions-container')) {
                    setShowSuggestions(Array(playerCount).fill(false));
                    setSuggestions([]);
                    setActiveSuggestionIndex(-1);
                }
            };

            document.addEventListener('mousedown', handleClickOutside);
            return () => {
                document.removeEventListener('mousedown', handleClickOutside);
            };
        }, [playerCount]);

        // Fetch temple users for autocomplete
        const fetchTempleUsers = async (searchTerm, playerIndex) => {
            try {
                setLoadingSuggestions(true);
                const response = await userAPI.getTempleUsers();
                
                const templeUsers = response;
                
                // Filter users whose Aadhaar number starts with the search term and match gender
                const filteredUsers = templeUsers.filter(user => {
                    if (!user.aadhar_number) return false;
                    const aadharStr = user.aadhar_number.toString();
                    const searchStr = searchTerm.toString();
                    const aadharMatches = aadharStr.startsWith(searchStr);
                    
                    // For mixed gender events (ALL), filter by position
                    if (gender === 'ALL') {
                        // First player (index 0) should be MALE, second player (index 1) should be FEMALE
                        const expectedGender = playerIndex === 0 ? 'MALE' : 'FEMALE';
                        return aadharMatches && user.gender === expectedGender;
                    }
                    
                    // For specific gender events, filter by gender
                    return aadharMatches && user.gender === gender;
                });
                
                setSuggestions(filteredUsers);
            } catch (error) {
                console.error('Error fetching temple users:', error);
                setSuggestions([]);
            } finally {
                setLoadingSuggestions(false);
            }
        };

        // Debounced search for suggestions
        const debouncedFetchSuggestions = useDebounce((searchTerm, playerIndex) => {
            if (searchTerm.length >= 1) {
                fetchTempleUsers(searchTerm, playerIndex);
            } else {
                setSuggestions([]);
            }
        }, 300);

        const searchUserByAadhar = async (aadharNumber, index) => {
            try {
                setLoadingPlayers(prev => {
                    const newState = [...prev];
                    newState[index] = true;
                    return newState;
                });

                const response = await userAPI.searchByAadhar(aadharNumber);

                const user = response;

                if (!userProfile || user.temple_id !== userProfile.temple_id) {
                    setErrors(prev => {
                        const newState = [...prev];
                        newState[index] = 'User belongs to a different temple';
                        return newState;
                    });
                    return;
                }

                // For mixed gender events, validate gender based on position
                if (gender === 'ALL') {
                    const expectedGender = index === 0 ? 'MALE' : 'FEMALE';
                    if (user.gender !== expectedGender) {
                        setErrors(prev => {
                            const newState = [...prev];
                            newState[index] = `Position ${index + 1} must be ${expectedGender}`;
                            return newState;
                        });
                        return;
                    }
                } else if (user.gender !== gender) {
                    // For specific gender events, validate gender matches
                    setErrors(prev => {
                        const newState = [...prev];
                        newState[index] = `This event is for ${gender} participants only`;
                        return newState;
                    });
                    return;
                }

                setPlayers(prev => {
                    const newState = [...prev];
                    newState[index] = {
                        ...newState[index],
                        name: user.name,
                        aadharNumber: user.aadhar_number,
                        profileId: user.id
                    };
                    return newState;
                });

                setErrors(prev => {
                    const newState = [...prev];
                    newState[index] = null;
                    return newState;
                });
            } catch (error) {
                setErrors(prev => {
                    const newState = [...prev];
                    newState[index] = error.message || 'Error fetching user details';
                    return newState;
                });
            } finally {
                setLoadingPlayers(prev => {
                    const newState = [...prev];
                    newState[index] = false;
                    return newState;
                });
            }
        };

        // Use our custom debounce hook
        const debouncedSearch = useDebounce((aadharNumber, index) => {
            if (aadharNumber.length === 12) {
                searchUserByAadhar(aadharNumber, index);
            }
        }, 500);

        const handlePlayerChange = (index, field, value) => {
            const newPlayers = [...players];
            newPlayers[index] = { ...newPlayers[index], [field]: value };
            setPlayers(newPlayers);

            if (field === 'aadharNumber') {
                
                // Check for duplicate Aadhaar numbers
                const duplicateIndex = newPlayers.findIndex((player, idx) => 
                    idx !== index && 
                    player.aadharNumber && 
                    player.aadharNumber === value
                );

                // Clear previous error
                setErrors(prev => {
                    const newState = [...prev];
                    newState[index] = null;
                    return newState;
                });

                // Set error if duplicate found
                if (duplicateIndex !== -1 && value.length > 0) {
                    setErrors(prev => {
                        const newState = [...prev];
                        newState[index] = 'This person is already added to the team';
                        return newState;
                    });
                    return; // Don't proceed with suggestions or search if duplicate
                }

                // Show suggestions dropdown from 1 digit
                setShowSuggestions(prev => {
                    const newState = [...prev];
                    newState[index] = value.length >= 1;
                    return newState;
                });

                // Fetch suggestions
                debouncedFetchSuggestions(value, index);

                // Only search for exact match if Aadhaar number is 12 digits
                if (value.length === 12) {
                    debouncedSearch(value, index);
                }
            }
        };

        const handleSuggestionSelect = (suggestion, index) => {
            // Check for duplicate Aadhaar numbers before setting
            const duplicateIndex = players.findIndex((player, idx) => 
                idx !== index && 
                player.aadharNumber && 
                player.aadharNumber === suggestion.aadhar_number
            );

            if (duplicateIndex !== -1) {
                setErrors(prev => {
                    const newState = [...prev];
                    newState[index] = 'This person is already added to the team';
                    return newState;
                });
                return; // Don't set the suggestion if duplicate
            }

            // For mixed gender events, validate gender based on position
            if (gender === 'ALL') {
                const expectedGender = index === 0 ? 'MALE' : 'FEMALE';
                if (suggestion.gender !== expectedGender) {
                    setErrors(prev => {
                        const newState = [...prev];
                        newState[index] = `Position ${index + 1} must be ${expectedGender}`;
                        return newState;
                    });
                    return; // Don't set the suggestion if gender doesn't match position
                }
            } else if (suggestion.gender !== gender) {
                // For specific gender events, validate gender matches
                setErrors(prev => {
                    const newState = [...prev];
                    newState[index] = `This event is for ${gender} participants only`;
                    return newState;
                });
                return; // Don't set the suggestion if gender doesn't match
            }

            setPlayers(prev => {
                const newState = [...prev];
                newState[index] = {
                    ...newState[index],
                    name: suggestion.name,
                    aadharNumber: suggestion.aadhar_number,
                    profileId: suggestion.id
                };
                return newState;
            });

            // Hide suggestions
            setShowSuggestions(prev => {
                const newState = [...prev];
                newState[index] = false;
                return newState;
            });

            setSuggestions([]);
            setErrors(prev => {
                const newState = [...prev];
                newState[index] = null;
                return newState;
            });
        };

        const handleSubmitForm = () => {
            // Check for duplicates before submitting
            const aadharNumbers = players
                .filter(player => player.aadharNumber && player.profileId)
                .map(player => player.aadharNumber);
            
            const uniqueAadharNumbers = new Set(aadharNumbers);
            
            if (aadharNumbers.length !== uniqueAadharNumbers.size) {
                showErrorModal('Validation Error', 'Team cannot have duplicate members. Please remove duplicates before submitting.');
                return;
            }


            // Validate mixed gender events (ALL gender) must have one MALE and one FEMALE
            if (gender === 'ALL') {
                const validPlayers = players.filter(player => player.aadharNumber && player.profileId);
                if (validPlayers.length !== 2) {
                    showErrorModal('Validation Error', 'Mixed gender events must have exactly 2 participants.');
                    return;
                }

                // Prevent duplicate registration of the same team (same two Aadhaar numbers in any order)
                const thisTeamAadhaars = validPlayers.map(p => p.aadharNumber).sort().join(',');
                const duplicateTeam = registeredTeams.some(team => {
                    const teamAadhaars = team.members.map(m => m.aadhar_number).sort().join(',');
                    return teamAadhaars === thisTeamAadhaars && (!editMode || team.id !== editingTeamId);
                });
                if (duplicateTeam) {
                    showErrorModal('Registration Error', 'This team is already registered for this event.');
                    return;
                }

                // Prevent duplicate registration of a player in any team for this event
                const allRegisteredAadhaars = registeredTeams.flatMap(team => team.members.map(m => m.aadhar_number));
                const duplicatePlayer = validPlayers.some(p => allRegisteredAadhaars.includes(p.aadharNumber) && (!editMode || !registeredTeams.some(team => team.id === editingTeamId && team.members.some(m => m.aadhar_number === p.aadharNumber))));
                if (duplicatePlayer) {
                    showErrorModal('Registration Error', 'One or both participants are already registered in another team for this event.');
                    return;
                }

                // Fetch gender information for the selected players
                const validateMixedGender = async () => {
                    try {
                        const genderPromises = validPlayers.map(player => 
                            userAPI.searchByAadhar(player.aadharNumber)
                        );
                        const responses = await Promise.all(genderPromises);
                        const playerGenders = responses.map(response => response.gender);
                        // Check that first player is MALE and second player is FEMALE
                        if (playerGenders[0] !== 'MALE') {
                            showErrorModal('Validation Error', 'First participant must be MALE.');
                            return;
                        }
                        if (playerGenders[1] !== 'FEMALE') {
                            showErrorModal('Validation Error', 'Second participant must be FEMALE.');
                            return;
                        }
                        // If validation passes, proceed with submission
                        handleSubmit(eventName, gender, players, editingTeamId);
                    } catch (error) {
                        showErrorModal('Error', 'Error validating participant genders. Please try again.');
                    }
                };
                validateMixedGender();
                return;
            }

            handleSubmit(eventName, gender, players, editingTeamId);
        };



        const handleEditTeam = (team) => {
            // Set the team data for editing
            let teamPlayers;
            
            if (isMixedGender) {
                // For mixed gender events, sort members by gender: MALE first, then FEMALE
                const sortedMembers = team.members.sort((a, b) => {
                    if (a.gender === 'MALE' && b.gender === 'FEMALE') return -1;
                    if (a.gender === 'FEMALE' && b.gender === 'MALE') return 1;
                    return 0;
                });
                
                teamPlayers = Array(playerCount).fill({ name: '', aadharNumber: '', profileId: '' }).map((_, index) => {
                    const member = sortedMembers[index];
                    return member ? {
                        name: `${member.first_name} ${member.last_name || ''}`.trim(),
                        aadharNumber: member.aadhar_number || '',
                        profileId: member.id
                    } : { name: '', aadharNumber: '', profileId: '' };
                });
            } else {
                // For single gender events, use original order
                teamPlayers = Array(playerCount).fill({ name: '', aadharNumber: '', profileId: '' }).map((_, index) => {
                    const member = team.members[index];
                    return member ? {
                        name: `${member.first_name} ${member.last_name || ''}`.trim(),
                        aadharNumber: member.aadhar_number || '',
                        profileId: member.id
                    } : { name: '', aadharNumber: '', profileId: '' };
                });
            }
            
            setPlayers(teamPlayers);
            setEditingTeamId(team.id);
            setEditMode(true);
            setErrors(Array(playerCount).fill(null));
            setSuggestions([]);
            setShowSuggestions(Array(playerCount).fill(false));
        };

        const handleCancelEdit = () => {
            // Reset to empty form for new team registration
            setPlayers(Array(playerCount).fill({ name: '', aadharNumber: '', profileId: '' }));
            setEditingTeamId(null);
            setEditMode(false);
            setErrors(Array(playerCount).fill(null));
            setSuggestions([]);
            setShowSuggestions(Array(playerCount).fill(false));
        };

        return (
            <div className="space-y-4">
                {/* Show existing teams for mixed gender events */}
                {isMixedGender && registeredTeams.length > 0 && (
                    <div className="mb-6">
                        <h4 className="text-lg font-semibold mb-3 text-[#2A2A2A]">
                            Registered Teams ({registeredTeams.length})
                            <span className="text-sm font-normal ml-2 text-gray-600">
                                (ACCEPTED: {acceptedTeamsCount}/3)
                            </span>
                        </h4>
                        <div className="space-y-3">
                            {registeredTeams.map((team, teamIndex) => (
                                <div 
                                    key={team.id} 
                                    className={`p-4 rounded-lg border ${
                                        team.status === 'ACCEPTED' 
                                            ? 'bg-green-50 border-green-200' 
                                            : 'bg-yellow-50 border-yellow-200'
                                    }`}
                                >
                                    <div className="flex justify-between items-center mb-2">
                                        <div className="flex items-center gap-2">
                                            <h5 className="font-semibold text-[#2A2A2A]">Team {teamIndex + 1}</h5>
                                            <span className={`px-2 py-0.5 rounded text-xs font-medium ${
                                                team.status === 'ACCEPTED' 
                                                    ? 'bg-green-100 text-green-800' 
                                                    : 'bg-yellow-100 text-yellow-800'
                                            }`}>
                                                {team.status}
                                            </span>
                                        </div>
                                        <div className="flex gap-2">
                                            {/* Accept button - only show for PENDING teams and if less than 3 ACCEPTED */}
                                            {team.status === 'PENDING' && canAcceptMore && (
                                                <button
                                                    className="px-3 py-1 bg-green-600 text-white rounded text-sm hover:bg-green-700 disabled:opacity-50"
                                                    onClick={() => handleAcceptTeam(team.id)}
                                                    disabled={loading}
                                                >
                                                    Accept
                                                </button>
                                            )}
                                            <button
                                                className="px-3 py-1 bg-[#D35D38] text-white rounded text-sm hover:opacity-90"
                                                onClick={() => handleEditTeam(team)}
                                            >
                                                Edit
                                            </button>
                                            <button
                                                className="px-3 py-1 bg-red-600 text-white rounded text-sm hover:bg-red-700 disabled:opacity-50"
                                                onClick={() => handleDeleteTeam(team.id)}
                                                disabled={loading}
                                            >
                                                Delete
                                            </button>
                                        </div>
                                    </div>
                                    <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                                        {team.members
                                            .sort((a, b) => {
                                                // Sort members: MALE first, then FEMALE
                                                if (a.gender === 'MALE' && b.gender === 'FEMALE') return -1;
                                                if (a.gender === 'FEMALE' && b.gender === 'MALE') return 1;
                                                return 0;
                                            })
                                            .map((member, memberIndex) => (
                                            <div key={member.id} className="text-sm">
                                                <span className="font-medium text-[#D35D38]">
                                                    {member.gender}:
                                                </span>
                                                <span className="ml-2 text-[#2A2A2A]">
                                                    {member.first_name} {member.last_name || ''} ({member.aadhar_number})
                                                </span>
                                            </div>
                                        ))}
                                    </div>
                                </div>
                            ))}
                        </div>
                    </div>
                )}

                {/* Team Registration Form */}
                <div className="">
                    <h4 className="text-lg font-semibold mb-3 text-[#2A2A2A]">
                        {isMixedGender && registeredTeams.length > 0 ? 'Add New Team' : ''}
                    </h4>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    {players.map((player, i) => (
                        <div key={i} className="flex gap-2 items-center">
                                <span className="w-8 text-right">
                                    {i + 1}.
                                    {/* {gender === 'ALL' && (
                                        <span className="block text-xs font-medium text-[#D35D38]">
                                            {i === 0 ? 'MALE' : 'FEMALE'}
                                        </span>
                                    )} */}
                                </span>
                                <div className="w-1/2 relative">
                                <input
                                    type="text"
                                        placeholder={`Aadhaar Number ${gender === 'ALL' ? `(${i === 0 ? 'MALE' : 'FEMALE'})` : ''}`}
                                        className={`w-full p-2 border rounded ${!editMode && registeredTeams.length > 0 ? 'bg-gray-100' : ''}`}
                                    value={player.aadharNumber}
                                    onChange={(e) => handlePlayerChange(i, 'aadharNumber', e.target.value)}
                                    maxLength={12}
                                        readOnly={!editMode && registeredTeams.length > 0 && !isMixedGender}
                                />
                                    {loadingPlayers[i] && editMode && (
                                    <div className="text-sm text-gray-500">Loading...</div>
                                )}
                                {errors[i] && (
                                    <div className="text-sm text-red-500">{errors[i]}</div>
                                )}
                                    
                                                                    {/* Suggestions Dropdown */}
                                {showSuggestions[i] && suggestions.length > 0 && (editMode || registeredTeams.length === 0 || isMixedGender) && (
                                        <div className="suggestions-container absolute z-10 w-full mt-1 bg-white border border-gray-300 rounded-md shadow-lg max-h-48 overflow-y-auto">
                                            {loadingSuggestions ? (
                                                <div className="p-2 text-sm text-gray-500">Loading suggestions...</div>
                                            ) : (
                                                suggestions.map((suggestion, idx) => (
                                                    <div
                                                        key={idx}
                                                        className={`p-2 hover:bg-blue-50 cursor-pointer border-b border-gray-100 last:border-b-0 ${
                                                            idx === activeSuggestionIndex ? 'bg-blue-50' : ''
                                                        }`}
                                                        onClick={() => handleSuggestionSelect(suggestion, i)}
                                                    >
                                                        <div className="font-medium text-sm text-gray-900">{suggestion.aadhar_number}</div>
                                                        <div className="text-xs text-gray-600">{suggestion.name}</div>
                                                    </div>
                                                ))
                                            )}
                                        </div>
                                )}
                            </div>
                            <input
                                type="text"
                                placeholder="Name"
                                    className={`w-1/2 p-2 border rounded ${!editMode && registeredTeams.length > 0 ? 'bg-gray-100' : ''} ${player.profileId ? 'bg-gray-50' : ''}`}
                                value={player.name}
                                onChange={(e) => handlePlayerChange(i, 'name', e.target.value)}
                                    readOnly={(!editMode && registeredTeams.length > 0 && !isMixedGender) || loadingPlayers[i] || player.profileId}
                            />
                        </div>
                    ))}
                </div>
                    <div className="flex gap-2 mt-4">
                        {editMode ? (
                            // Edit mode - show Save, Cancel, and Delete buttons
                            <>
                                <button
                                    className={`px-4 py-2 ${buttonColor} text-white rounded hover:opacity-90 disabled:opacity-50`}
                                    onClick={handleSubmitForm}
                                    disabled={loading || errors.some(error => error !== null) || !userProfile}
                                >
                                    {loading ? 'Processing...' : 'Save Changes'}
                                </button>
                                <button
                                    className="px-4 py-2 bg-gray-500 text-white rounded hover:opacity-90"
                                    onClick={handleCancelEdit}
                                    disabled={loading}
                                >
                                    Cancel
                                </button>
                                {editingTeamId && (
                                    <button
                                        className="px-4 py-2 bg-red-600 text-white rounded hover:bg-red-700 disabled:opacity-50"
                                        onClick={() => handleDeleteTeam(editingTeamId)}
                                        disabled={loading}
                                    >
                                        Delete Team
                                    </button>
                                )}
                            </>
                        ) : (
                            // New team registration
                <button
                                className={`px-4 py-2 ${buttonColor} text-white rounded hover:opacity-90 disabled:opacity-50`}
                                onClick={handleSubmitForm}
                                disabled={loading || errors.some(error => error !== null) || !userProfile}
                >
                                {loading ? 'Processing...' : `Submit ${eventName} Team`}
                </button>
                        )}
                    </div>
                </div>
            </div>
        );
    };

    if (!userProfile) {
        return (
                    <section className="p-6 bg-[#F0F0F0] min-h-screen">
            <div className="max-w-6xl mx-auto bg-white p-6 rounded-lg shadow-md">
                <div className="text-center">
                    <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-[#D35D38] mx-auto"></div>
                    <p className="mt-2 text-[#2A2A2A]">Loading...</p>
                </div>
            </div>
        </section>
        );
    }

    // Check if user has TEMPLE_ADMIN role
    if (userProfile.role !== 'TEMPLE_ADMIN') {
    return (
                    <section className="p-6 bg-[#F0F0F0] min-h-screen">
            <div className="max-w-6xl mx-auto bg-white p-6 rounded-lg shadow-md">
                <h2 className="text-2xl font-bold mb-6 text-[#2A2A2A]">Group Events Registration</h2>
                <div className="text-center p-8">
                    <div className="text-[#D35D38] text-xl font-semibold mb-4">
                        Access Denied
                    </div>
                    <p className="text-[#5A5A5A] mb-4">
                        Only Temple Administrators can register teams for group events.
                    </p>
                    <p className="text-sm text-[#5A5A5A]">
                        Your current role: {userProfile.role}
                    </p>
                </div>
            </div>
        </section>
        );
    }

    // Modal Component
    const Modal = () => {
        if (!showModal) return null;

        const getModalIcon = () => {
            switch (modalType) {
                case 'success':
                    return (
                        <div className="mx-auto flex items-center justify-center h-12 w-12 rounded-full bg-green-100">
                            <svg className="h-6 w-6 text-green-600" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
                            </svg>
                        </div>
                    );
                case 'error':
                    return (
                        <div className="mx-auto flex items-center justify-center h-12 w-12 rounded-full bg-red-100">
                            <svg className="h-6 w-6 text-red-600" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                            </svg>
                        </div>
                    );
                case 'info':
                    return (
                        <div className="mx-auto flex items-center justify-center h-12 w-12 rounded-full bg-blue-100">
                            <svg className="h-6 w-6 text-blue-600" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
                            </svg>
                        </div>
                    );
                case 'confirm':
                    return (
                        <div className="mx-auto flex items-center justify-center h-12 w-12 rounded-full bg-red-100">
                            <svg className="h-6 w-6 text-red-600" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z" />
                            </svg>
                        </div>
                    );
                default:
                    return null;
            }
        };

        const getModalButtonColor = () => {
            switch (modalType) {
                case 'success':
                    return 'bg-green-600 hover:bg-green-700';
                case 'error':
                case 'confirm':
                    return 'bg-red-600 hover:bg-red-700';
                case 'info':
                    return 'bg-blue-600 hover:bg-blue-700';
                default:
                    return 'bg-[#D35D38] hover:bg-[#B84A2E]';
            }
        };

        return (
            <div className="fixed inset-0 flex items-center justify-center backdrop-blur-sm bg-white/10 z-50">
                <div className="bg-white p-6 rounded shadow-lg min-w-[300px] max-w-md">
                    <div className="flex items-center mb-4">
                        {getModalIcon()}
                        <h3 className={`text-lg font-semibold ml-3 ${
                            modalType === 'success' ? 'text-green-900' : 
                            modalType === 'error' || modalType === 'confirm' ? 'text-red-900' : 
                            'text-blue-900'
                        }`}>
                            {modalTitle}
                        </h3>
                    </div>
                    
                    <p className={`text-sm mb-4 ${
                        modalType === 'success' ? 'text-green-700' : 
                        modalType === 'error' ? 'text-red-700' : 
                        modalType === 'confirm' ? 'text-gray-700' : 
                        'text-blue-700'
                    }`}>
                        {modalMessage}
                    </p>
                    
                    {/* Close button for error and info modals */}
                    {(modalType === 'info' || modalType === 'error') && (
                        <div className="flex justify-end">
                            <button
                                onClick={closeModal}
                                className={`${getModalButtonColor()} text-white px-4 py-2 rounded-lg hover:opacity-90 transition`}
                            >
                                Close
                            </button>
                        </div>
                    )}
                    
                    {/* Cancel / Delete buttons for confirm modals */}
                    {modalType === 'confirm' && (
                        <div className="flex justify-end gap-3">
                            <button
                                onClick={closeModal}
                                className="px-4 py-2 rounded-lg border border-gray-300 text-gray-700 hover:bg-gray-100 transition"
                            >
                                Cancel
                            </button>
                            <button
                                onClick={confirmDeleteTeam}
                                className={`${getModalButtonColor()} text-white px-4 py-2 rounded-lg hover:opacity-90 transition`}
                            >
                                Delete
                            </button>
                        </div>
                    )}

                    {/* Show auto-close message for success modals */}
                    {modalType === 'success' && (
                        <div className="text-center text-xs text-gray-500 mt-2">
                            This message will close automatically...
                        </div>
                    )}
                </div>
            </div>
        );
    };

    return (
        <section className="min-h-screen bg-[#F0F0F0]">
            {/* Modal */}
            <Modal />
            
            <div className="px-4 py-6 max-w-6xl mx-auto  m-4">
                <h2 className="text-2xl font-bold mb-6 text-[#2A2A2A]">Group Events Registration</h2>
                <p className='font-extrabold text-[#D35D38] pb-4'>**Participants in team events must register before the temple admin adds their names.**</p>

                {error && (
                    <div className="mb-4 p-4 bg-red-100 border border-red-400 text-red-700 rounded">
                        {error}
                    </div>
                )}

                {success && (
                    <div className="mb-4 p-4 bg-green-100 border border-green-400 text-green-700 rounded">
                        {success}
                    </div>
                )}

                {/* Registration Forms */}
                <div className="mb-10">
                    <h3 className="text-xl font-semibold mb-4 text-[#2A2A2A]">Team Registration</h3>
                    
                    {/* Men's Section */}
                    <div className="mb-8">
                        <h4 className="text-lg font-semibold mb-4 text-[#D35D38]">Men's Events</h4>
                    <div className="space-y-6">
                            <CollapsibleList title="Volleyball (9 Players)">
                                <TeamForm eventName="Volleyball" playerCount={9} gender="MALE" buttonColor="bg-[#D35D38]" />
                        </CollapsibleList>
                            <CollapsibleList title="Tug of War (10 Players)">
                                <TeamForm eventName="Tug of War" playerCount={10} gender="MALE" buttonColor="bg-[#D35D38]" />
                        </CollapsibleList>
                            <CollapsibleList title="Relay - 100 X 4 (4 Players)">
                                <TeamForm eventName="Relay - 100 X 4" playerCount={4} gender="MALE" buttonColor="bg-[#D35D38]" />
                        </CollapsibleList>
                    </div>
                </div>

                {/* Women's Section */}
                    <div className="mb-8">
                        <h4 className="text-lg font-semibold mb-4 text-[#D35D38]">Women's Events</h4>
                    <div className="space-y-6">
                        <CollapsibleList title="Throwball (10 Players)">
                                <TeamForm eventName="Throwball" playerCount={10} gender="FEMALE" buttonColor="bg-[#D35D38]" />
                            </CollapsibleList>
                            <CollapsibleList title="Tug of War (10 Players)">
                                <TeamForm eventName="Tug of War" playerCount={10} gender="FEMALE" buttonColor="bg-[#D35D38]" />
                        </CollapsibleList>
                            <CollapsibleList title="Relay - 100 X 4 (4 Players)">
                                <TeamForm eventName="Relay - 100 X 4" playerCount={4} gender="FEMALE" buttonColor="bg-[#D35D38]" />
                        </CollapsibleList>
                        </div>
                    </div>

                    {/* Mixed Gender Events */}
                    <div>
                        <h4 className="text-lg font-semibold mb-4 text-[#D35D38]">Mixed Gender Events</h4>
                        <div className="mb-4 p-3 bg-blue-50 border border-blue-200 rounded-lg">
                            <p className="text-sm text-blue-800 font-medium">
                                <span className="font-bold">Note:</span> Mixed gender events require exactly one MALE and one FEMALE participant.
                            </p>
                            <p className="text-sm text-blue-700 mt-1">
                                <span className="font-semibold">Order:</span> First participant must be MALE, second participant must be FEMALE.
                            </p>
                            <p className="text-sm text-blue-700 mt-1">
                                <span className="font-semibold">Team Limit:</span> Maximum 3 teams can have ACCEPTED status. Additional registrations will be in PENDING status.
                            </p>
                        </div>
                        <div className="space-y-6">
                            <CollapsibleList title="Couple Relay - 50 x 2 (2 Players)">
                                <TeamForm eventName="Couple Relay - 50 x 2" playerCount={2} gender="ALL" buttonColor="bg-[#D35D38]" />
                        </CollapsibleList>
                        </div>
                    </div>
                </div>
            </div>
        </section>
    );
};

export default TeamEvents;